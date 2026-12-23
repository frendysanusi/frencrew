import { Link } from '@tanstack/react-router';
import { Check, ExternalLink, LoaderCircle } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { buttonVariants } from '@/components/ui/button.tsx';
import type { Cli, SignInStart, SignInStatus } from '../shared/types.ts';
import { api } from './client.ts';

export const SIGN_IN: Record<Cli, { label: string; about: string; site: string }> = {
  claude: {
    label: 'Claude',
    about: 'Claude models, run by Claude Code on your Claude plan.',
    site: "Claude's website",
  },
  codex: {
    label: 'Codex',
    about: 'OpenAI models, run by Codex on your ChatGPT plan.',
    site: "OpenAI's website",
  },
};

// The look of the shared Button, for plain buttons and links that are not one yet.
// A disabled one still takes the pointer, so its title can say why it is disabled.
const reason = 'cursor-pointer disabled:pointer-events-auto disabled:cursor-not-allowed';
export const primary = `${buttonVariants()} ${reason}`;
export const secondary = `${buttonVariants({ variant: 'outline' })} ${reason}`;

const Waiting = ({ children }: { children: string }) => (
  <p className="flex items-center gap-2 text-sm text-muted-foreground">
    <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />
    {children}
  </p>
);

// Whether each CLI is signed in, asked again whenever the window gets focus. Null until known.
export function useSignInStatus() {
  const [status, setStatus] = useState<SignInStatus | null>(null);
  useEffect(() => {
    // Asking starts a build of the sandbox image when there is none, so a failed build is not
    // asked about again on every return to the window.
    let failed = false;
    const load = () =>
      failed ||
      api<SignInStatus>('GET', '/api/signin').then(
        (found) => {
          failed = found.image === 'failed';
          setStatus(found);
        },
        () => {},
      );
    void load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  return status;
}

// Signs one CLI in, from wherever it is needed.
export function SignInDialog({ cli, onClose }: { cli: Cli; onClose: () => void }) {
  const { label, site } = SIGN_IN[cli];
  const dialog = useRef<HTMLDialogElement>(null);
  const [link, setLink] = useState<SignInStart | null>(null);
  const [state, setState] = useState<'starting' | 'waiting' | 'done' | 'failed'>('starting');
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` starts the sign-in again
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    // A newer start replaces this one on the server, so only its answer counts.
    let current = true;
    api<SignInStart>('POST', `/api/signin/${cli}`).then(
      (started) => {
        if (!current) return;
        setLink(started);
        setState('waiting');
      },
      (e: Error) => {
        if (!current) return;
        setError(e.message);
        setState('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [cli, attempt]);

  useEffect(() => {
    if (state !== 'waiting') return;
    const timer = setInterval(() => {
      api<SignInStatus>('GET', '/api/signin').then(
        ({ signingIn }) => {
          const result = signingIn[cli];
          if (result === 'done' || result === 'failed') setState(result);
        },
        () => {},
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [state, cli]);

  const close = () => {
    if (state === 'waiting' || state === 'starting') api('DELETE', `/api/signin/${cli}`).catch(() => {});
    onClose();
  };

  const retry = () => {
    setError('');
    setLink(null);
    setSent(false);
    setCopied(false);
    setCode('');
    setState('starting');
    setAttempt(attempt + 1);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setError('');
      await api('POST', '/api/signin/claude/code', { code });
      setCode('');
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <dialog
      ref={dialog}
      onCancel={close}
      className="m-auto w-full max-w-md rounded-lg border border-border bg-background p-6 text-foreground backdrop:bg-black/40"
    >
      <h2 className="font-semibold">Sign in to {label}</h2>
      <p className="mt-1 mb-5 text-sm text-muted-foreground">
        You sign in on {site}. frencrew never sees your password or your login.
      </p>
      {state === 'starting' && <Waiting>Starting the sign-in. This can take half a minute.</Waiting>}
      {state === 'waiting' && link && (
        <ol className="space-y-5 text-sm">
          <li>
            <div className="mb-2 font-medium">1. Sign in on {site}</div>
            <a href={link.url} target="_blank" rel="noreferrer" className={`${primary} inline-flex gap-1.5`}>
              Open the sign-in page
              <ExternalLink size={14} className="self-center" aria-hidden />
            </a>
          </li>
          {link.code ? (
            <li>
              <div className="mb-2 font-medium">2. Enter this code there</div>
              <div className="flex items-center gap-2">
                <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-base tracking-wider">
                  {link.code}
                </code>
                <button
                  type="button"
                  className={secondary}
                  onClick={() =>
                    navigator.clipboard.writeText(link.code ?? '').then(
                      () => setCopied(true),
                      () => {},
                    )
                  }
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="mt-2 text-muted-foreground">The code expires in 15 minutes.</p>
            </li>
          ) : (
            <li>
              <div className="mb-2 font-medium">2. Paste the code it gives you</div>
              <form onSubmit={submit} className="flex gap-2">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 font-mono text-sm"
                  aria-label="Code"
                />
                <button type="submit" className={secondary} disabled={!code.trim()}>
                  Submit
                </button>
              </form>
            </li>
          )}
          <li>
            <Waiting>
              {sent
                ? `Code sent. Waiting for ${label} to confirm it.`
                : 'Waiting for you to finish signing in.'}
            </Waiting>
          </li>
        </ol>
      )}
      {state === 'done' && (
        <p className="flex items-center gap-2 text-sm">
          <Check size={16} className="shrink-0 text-green-700 dark:text-green-400" aria-hidden />
          You're signed in to {label}.
        </p>
      )}
      {state === 'failed' && (
        <p className="text-sm text-destructive">
          {error || "The sign-in didn't finish."}
          {cli === 'codex' &&
            ' If it keeps failing, turn on device code sign-in in your ChatGPT security settings.'}
        </p>
      )}
      {error && state === 'waiting' && <p className="mt-3 text-sm text-destructive">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        {state === 'failed' && (
          <button type="button" className={secondary} onClick={close}>
            Cancel
          </button>
        )}
        {state === 'failed' ? (
          <button type="button" className={primary} onClick={retry}>
            Try again
          </button>
        ) : (
          <button type="button" className={state === 'done' ? primary : secondary} onClick={close}>
            {state === 'done' ? 'Done' : 'Cancel'}
          </button>
        )}
      </div>
    </dialog>
  );
}

// Shown where a model is needed and there is none: no CLI is signed in and no provider added. `onClose`: a sign-in was closed, finished or not.
export function SignInCard({ onClose }: { onClose: () => void }) {
  const [cli, setCli] = useState<Cli | null>(null);
  return (
    <div className="rounded-xl border bg-card/80 p-4 shadow-xs">
      <div className="text-sm font-medium">Sign in to start</div>
      <p className="mt-1 text-sm text-muted-foreground">
        frencrew uses your own Claude or ChatGPT account. Sign in to one of them, or both. Each signs in
        inside a sandbox, and frencrew never sees your login.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={() => setCli('claude')}>
          Sign in to Claude
        </button>
        <button type="button" className={secondary} onClick={() => setCli('codex')}>
          Sign in to Codex
        </button>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        Or{' '}
        <Link to="/settings" className="text-primary underline-offset-4 hover:underline">
          add a provider in Settings
        </Link>{' '}
        to use other models with your own key.
      </p>
      {cli && (
        <SignInDialog
          cli={cli}
          onClose={() => {
            setCli(null);
            onClose();
          }}
        />
      )}
    </div>
  );
}
