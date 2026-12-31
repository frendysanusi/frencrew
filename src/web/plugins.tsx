import { Check, Copy, ExternalLink, GitBranch, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { GitHubStatus, SignInStart } from '../shared/types.ts';
import { api } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { primary, secondary } from './signin.tsx';

// Optional connections. frencrew works without them.
export function PluginsSection() {
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [login, setLogin] = useState<SignInStart | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    () => api<GitHubStatus>('GET', '/api/plugins/github').then(setStatus, (e: Error) => setError(e.message)),
    [],
  );
  useEffect(() => void load(), [load]);
  // While GitHub waits for the code, ask whether it has arrived.
  useEffect(() => {
    if (!login) return;
    const timer = setInterval(load, 2500);
    return () => clearInterval(timer);
  }, [login, load]);
  useEffect(() => {
    if (!login || !status) return;
    if (status.connected) setLogin(null);
    else if (status.signingIn === 'failed') {
      setLogin(null);
      setError('The sign-in did not finish. Try again.');
    }
  }, [login, status]);

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      setLogin(await api<SignInStart>('POST', '/api/plugins/github'));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const disconnect = async () => {
    const sure = await confirmAction({
      title: 'Disconnect GitHub?',
      text: 'frencrew forgets its GitHub sign-in. Projects from GitHub then use git on this computer.',
      action: 'Disconnect',
      destructive: true,
    });
    if (!sure) return;
    await api('DELETE', '/api/plugins/github').catch((e: Error) => setError(e.message));
    await load();
  };
  const cancel = async () => {
    setLogin(null);
    await api('DELETE', '/api/plugins/github/signin').catch(() => {});
  };

  return (
    <section aria-label="Plugins" className="mt-10">
      <h2 className="mb-1 font-medium">Plugins</h2>
      <p className="mb-4 text-sm text-muted-foreground">Optional connections. frencrew works without them.</p>
      <div className="overflow-hidden rounded-xl border bg-card/80 shadow-xs">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="flex min-w-0 items-start gap-3">
            <GitBranch size={18} className="mt-0.5 shrink-0" aria-hidden />
            <div className="min-w-0">
              <div className="text-sm font-medium">GitHub</div>
              <div className="text-sm text-muted-foreground">
                Clone, pull and push projects from GitHub. The sign-in never enters a conversation's sandbox.
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-sm">
                <span
                  aria-hidden
                  className={`size-1.5 shrink-0 rounded-full ${status?.connected ? 'bg-green-500' : 'bg-muted-foreground/40'}`}
                />
                {!status ? 'Checking…' : status.connected ? 'Connected' : 'Not connected'}
              </div>
            </div>
          </div>
          {status?.connected ? (
            <button type="button" className={`shrink-0 ${secondary}`} onClick={disconnect}>
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              className={`shrink-0 ${primary}`}
              disabled={busy || !!login}
              onClick={connect}
            >
              {busy ? 'Starting…' : 'Connect'}
            </button>
          )}
        </div>
        {login && (
          <div className="flex flex-col gap-3 border-t px-4 py-3 text-sm">
            <p>Enter this code on GitHub:</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-lg tracking-widest">
                {login.code}
              </code>
              <button
                type="button"
                className={`${secondary} gap-1.5`}
                onClick={() => {
                  void navigator.clipboard.writeText(login.code ?? '');
                  setCopied(true);
                }}
              >
                {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <a
                href={login.url}
                target="_blank"
                rel="noreferrer"
                className={`${primary} inline-flex gap-1.5`}
              >
                Open GitHub
                <ExternalLink size={14} aria-hidden />
              </a>
            </div>
            <p className="flex items-center gap-2 text-muted-foreground">
              <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />
              Waiting for GitHub…
              <button
                type="button"
                className="text-primary underline-offset-4 hover:underline"
                onClick={cancel}
              >
                Cancel
              </button>
            </p>
          </div>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}
