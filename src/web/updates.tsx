import { LoaderCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { SandboxVersions, Versions } from '../shared/types.ts';
import { api } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { primary, secondary } from './signin.tsx';

const PARTS: [keyof Versions, string][] = [
  ['CLAUDE_CODE', 'Claude Code'],
  ['CLAUDE_ACP', 'Claude adapter'],
  ['CODEX', 'Codex'],
  ['CODEX_ACP', 'Codex adapter'],
];
const same = (a: Versions, b: Versions) => PARTS.every(([part]) => a[part] === b[part]);

// The CLIs inside the sandbox image: what is installed, and a way to update them or go back to
// the versions frencrew ships with.
export function SandboxSection() {
  const [now, setNow] = useState<SandboxVersions | null>(null);
  const [latest, setLatest] = useState<Versions | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<SandboxVersions>('GET', '/api/sandbox').then(setNow, (e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  const building = now?.image === 'building';
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [building, load]);

  const check = async () => {
    setChecking(true);
    setError('');
    try {
      setLatest(await api<Versions>('GET', '/api/sandbox/latest'));
    } catch (e) {
      setError((e as Error).message);
    }
    setChecking(false);
  };
  const build = async (how: 'update' | 'reset') => {
    const sure = await confirmAction(
      how === 'update'
        ? {
            title: 'Update sandbox?',
            text: "This takes a few minutes. Running conversations aren't interrupted. You can reset to the default versions at any time.",
            action: 'Update',
          }
        : {
            title: 'Reset to default versions?',
            text: "This takes a few minutes. Running conversations aren't interrupted.",
            action: 'Reset',
          },
    );
    if (!sure) return;
    setError('');
    try {
      setNow(await api<SandboxVersions>('POST', `/api/sandbox/${how}`));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const newer = !!now && !!latest && !same(now.installed, latest);
  return (
    <section aria-label="Sandbox" className="mt-10">
      <h2 className="mb-1 font-medium">Sandbox</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Claude Code and Codex run inside the sandbox. Update them to get new models.
      </p>
      <ul className="mb-3 divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs">
        {PARTS.map(([part, label]) => (
          <li key={part} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <div className="text-sm font-medium">{label}</div>
            <div className="shrink-0 font-mono text-xs">
              {now?.installed[part] ?? '…'}
              {now && latest && latest[part] !== now.installed[part] && (
                <span className="text-primary"> → {latest[part]}</span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {building && (
        <p className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />
          Updating. This takes a few minutes.
        </p>
      )}
      {now?.image === 'failed' && (
        <p className="mb-3 text-sm text-destructive">Update failed. Check that Docker is running.</p>
      )}
      {latest && now && !newer && !building && (
        <p className="mb-3 text-sm text-muted-foreground">Up to date.</p>
      )}
      {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {newer ? (
          <button type="button" className={primary} disabled={building} onClick={() => build('update')}>
            Update
          </button>
        ) : (
          <button
            type="button"
            className={`${secondary} gap-1.5`}
            disabled={checking || !now}
            onClick={check}
          >
            <RefreshCw size={14} className={checking ? 'animate-spin' : ''} aria-hidden />
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        )}
        {now && !same(now.installed, now.tested) && (
          <button type="button" className={secondary} disabled={building} onClick={() => build('reset')}>
            Reset to default
          </button>
        )}
      </div>
    </section>
  );
}
