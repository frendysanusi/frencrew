import { LoaderCircle, Monitor, Moon, Sun } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import type { Cli, SignInStatus } from '../shared/types.ts';
import { api } from './client.ts';
import { useNotify } from './notify.ts';
import { PluginsSection } from './plugins.tsx';
import { primary, SIGN_IN, SignInDialog, secondary } from './signin.tsx';
import { SkillsSection } from './skills.tsx';
import { useTheme } from './theme.ts';
import { SandboxSection } from './updates.tsx';

const CLIS: Cli[] = ['claude', 'codex'];
const THEMES = [
  ['system', 'System', Monitor],
  ['light', 'Light', Sun],
  ['dark', 'Dark', Moon],
] as const;

export function SettingsPage() {
  const [status, setStatus] = useState<SignInStatus | null>(null);
  const [error, setError] = useState('');
  const [active, setActive] = useState<Cli | null>(null);
  const { theme, setTheme } = useTheme();
  const notify = useNotify();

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
    <div className="mx-auto max-w-2xl p-8 max-sm:p-4">
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">Settings</h1>
      <h2 className="mb-1 font-medium">Accounts</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Your own Claude and ChatGPT accounts. frencrew never sees your login.
      </p>
      {!ready && status && status.image !== 'failed' && (
        <p className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />
          Building the sandbox. The first time takes a few minutes, and you can sign in once it is done.
        </p>
      )}
      {status?.image === 'failed' && (
        <p className="mb-4 text-sm text-destructive">
          The sandbox didn't build. Check that Docker is running, then reload.
        </p>
      )}
      {error && <p className="mb-4 text-sm text-destructive">{error}</p>}
      <ul className="divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs">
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
      <PluginsSection />
      <SandboxSection />
      <h2 className="mt-10 mb-1 font-medium">Appearance</h2>
      <p className="mb-4 text-sm text-muted-foreground">System follows your computer's setting.</p>
      <div
        role="radiogroup"
        aria-label="Theme"
        className="inline-flex gap-1 rounded-lg border bg-card/80 p-1 shadow-xs"
      >
        {THEMES.map(([value, label, Icon]) => (
          <Button
            key={value}
            role="radio"
            aria-checked={theme === value}
            variant={theme === value ? 'default' : 'ghost'}
            size="sm"
            className="cursor-pointer"
            onClick={() => setTheme(value)}
          >
            <Icon aria-hidden />
            {label}
          </Button>
        ))}
      </div>
      <h2 className="mt-10 mb-1 font-medium">Notifications</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        {notify.permission === 'unsupported'
          ? 'This browser has no notifications.'
          : notify.permission === 'denied'
            ? "Blocked for this site. Allow notifications in the browser's site settings, then switch this on."
            : 'Shown while frencrew is open in a tab.'}
      </p>
      <div className="flex items-center gap-3 text-sm">
        <Switch
          id="notify"
          checked={notify.on}
          disabled={notify.permission === 'unsupported'}
          onCheckedChange={(on) => void notify.setOn(on)}
        />
        <label htmlFor="notify" className="cursor-pointer">
          Tell me when a conversation needs me, finishes or fails
        </label>
      </div>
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
