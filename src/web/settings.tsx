import { LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Cli, SignInStatus } from '../shared/types.ts';
import { api } from './client.ts';
import { primary, SIGN_IN, SignInDialog, secondary } from './signin.tsx';
import { SkillsSection } from './skills.tsx';

const CLIS: Cli[] = ['claude', 'codex'];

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
      <h2 className="mb-1 font-medium">Accounts</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        frencrew uses your own Claude and ChatGPT accounts. Each one signs in inside a sandbox, and frencrew
        never sees your login.
      </p>
      {!ready && status && status.image !== 'failed' && (
        <p className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />
          Building the sandbox. The first time takes a few minutes, and you can sign in once it is done.
        </p>
      )}
      {status?.image === 'failed' && (
        <p className="mb-4 text-sm text-red-600">
          The sandbox didn't build. Check that Docker is running, then reload.
        </p>
      )}
      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
      <ul className="divide-y divide-border rounded-md border border-border">
        {CLIS.map((cli) => {
          const signedIn = ready && status[cli];
          return (
            <li key={cli} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <div className="text-sm font-medium">{SIGN_IN[cli].label}</div>
                <div className="text-sm text-muted-foreground">{SIGN_IN[cli].about}</div>
                <div className="mt-1.5 flex items-center gap-1.5 text-sm">
                  <span
                    aria-hidden
                    className={`size-1.5 shrink-0 rounded-full ${signedIn ? 'bg-green-500' : 'bg-muted-foreground/40'}`}
                  />
                  {!status
                    ? error
                      ? 'Could not check'
                      : 'Checking…'
                    : !ready
                      ? 'Waiting for the sandbox'
                      : signedIn
                        ? 'Signed in'
                        : 'Not signed in'}
                </div>
              </div>
              <button
                type="button"
                className={`shrink-0 ${signedIn ? secondary : primary}`}
                disabled={!ready}
                onClick={() => setActive(cli)}
              >
                {signedIn ? 'Sign in again' : 'Sign in'}
              </button>
            </li>
          );
        })}
      </ul>
      <SkillsSection />
      {active && (
        <SignInDialog
          cli={active}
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
