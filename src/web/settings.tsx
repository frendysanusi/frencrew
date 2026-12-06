import { useCallback, useEffect, useRef, useState } from 'react';
import type { Cli, SignInStart, SignInStatus } from '../shared/types.ts';

const CLIS: { cli: Cli; label: string }[] = [
  { cli: 'claude', label: 'Claude' },
  { cli: 'codex', label: 'Codex (ChatGPT)' },
];

const button =
  'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50';

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok)
    throw new Error(
      ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? res.statusText,
    );
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export function SettingsPage() {
  const [status, setStatus] = useState<SignInStatus | null>(null);
  const [error, setError] = useState('');
  const [active, setActive] = useState<Cli | null>(null);

  const load = useCallback(() => {
    api<SignInStatus>('GET', '/api/signin').then(setStatus, (e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);
  useEffect(() => {
    if (status?.image !== 'building' && status?.image !== 'missing') return;
    const timer = setTimeout(load, 3000);
    return () => clearTimeout(timer);
  }, [status, load]);

  const ready = status?.image === 'ready';
  return (
    <div className="mx-auto max-w-2xl p-8">
      <h1 className="mb-6 text-lg font-semibold">Settings</h1>
      <h2 className="mb-1 font-medium">Sign-in</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Each CLI signs in inside a sandbox. frencrew never sees your login.
      </p>
      {!ready && status && status.image !== 'failed' && (
        <p className="mb-4 text-sm text-muted-foreground">
          Building the sandbox. The first time takes a few minutes.
        </p>
      )}
      {status?.image === 'failed' && (
        <p className="mb-4 text-sm text-red-600">
          The sandbox didn't build. Check that Docker is running, then reload.
        </p>
      )}
      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
      <ul className="divide-y divide-border rounded-md border border-border">
        {CLIS.map(({ cli, label }) => (
          <li key={cli} className="flex items-center justify-between px-4 py-3">
            <div>
              <div className="text-sm font-medium">{label}</div>
              <div className="text-sm text-muted-foreground">
                {!status ? 'Checking…' : !ready ? '—' : status[cli] ? 'Signed in' : 'Not signed in'}
              </div>
            </div>
            <button type="button" className={button} disabled={!ready} onClick={() => setActive(cli)}>
              {ready && status[cli] ? 'Sign in again' : 'Sign in'}
            </button>
          </li>
        ))}
      </ul>
      {active && (
        <SignInDialog
          cli={active}
          label={CLIS.find((c) => c.cli === active)?.label ?? active}
          onClose={() => {
            setActive(null);
            setStatus(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function SignInDialog({ cli, label, onClose }: { cli: Cli; label: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [link, setLink] = useState<SignInStart | null>(null);
  const [state, setState] = useState<'starting' | 'waiting' | 'done' | 'failed'>('starting');
  const [error, setError] = useState('');
  const [code, setCode] = useState('');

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
  }, [cli]);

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

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      setError('');
      await api('POST', '/api/signin/claude/code', { code });
      setCode('');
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
      <h2 className="mb-4 font-semibold">Sign in to {label}</h2>
      {state === 'starting' && <p className="text-sm text-muted-foreground">Starting the sign-in…</p>}
      {state === 'waiting' && link && (
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li>
            Open{' '}
            <a href={link.url} target="_blank" rel="noreferrer" className="text-accent underline">
              the sign-in page
            </a>{' '}
            and sign in.
          </li>
          {link.code ? (
            <li>
              Enter this code: <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{link.code}</code>.
              It expires in 15 minutes.
            </li>
          ) : (
            <li>
              Copy the code it shows, and paste it here:
              <form onSubmit={submit} className="mt-2 flex gap-2">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 font-mono text-sm"
                  aria-label="Code"
                />
                <button type="submit" className={button} disabled={!code.trim()}>
                  Submit
                </button>
              </form>
            </li>
          )}
          <li className="text-muted-foreground">This window updates when you're signed in.</li>
        </ol>
      )}
      {state === 'done' && <p className="text-sm">You're signed in to {label}.</p>}
      {state === 'failed' && (
        <p className="text-sm text-red-600">
          {error || "Sign-in didn't finish. Try again."}
          {cli === 'codex' &&
            ' If it keeps failing, turn on device code sign-in in your ChatGPT security settings.'}
        </p>
      )}
      {error && state === 'waiting' && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <div className="mt-6 flex justify-end">
        <button type="button" className={button} onClick={close}>
          {state === 'done' ? 'Done' : 'Cancel'}
        </button>
      </div>
    </dialog>
  );
}
