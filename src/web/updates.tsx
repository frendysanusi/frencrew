import { LoaderCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { SandboxVersions, Versions } from '../shared/types.ts';
import { api } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { primary, secondary } from './signin.tsx';

const PARTS: [keyof Versions, string, string][] = [
  [
    'CLAUDE_CODE',
    'Claude Code',
    'The CLI that runs Claude conversations. It decides which Claude models are offered.',
  ],
  ['CLAUDE_ACP', 'Claude adapter', 'How frencrew talks to Claude Code.'],
  ['CODEX', 'Codex', 'The CLI that runs Codex conversations.'],
  [
    'CODEX_ACP',
    'Codex adapter',
    'How frencrew talks to Codex. Codex is kept at the version it is built for.',
  ],
];
const same = (a: Versions, b: Versions) => PARTS.every(([part]) => a[part] === b[part]);

// The CLIs inside the sandbox image: what is installed, and a way to move to the newest releases
// or back to the ones frencrew was tested with.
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
            title: 'Update the sandbox?',
            text: 'The sandbox image is rebuilt with the newest versions, which takes a few minutes. Conversations that are running go on with what they have. Newer versions were not tested with frencrew: if something breaks, come back here and go back to the tested ones.',
            action: 'Update',
          }
        : {
            title: 'Go back to the tested versions?',
            text: 'The sandbox image is rebuilt with the versions frencrew was tested with.',
            action: 'Go back',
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
        Claude Code and Codex are installed inside the sandbox, not taken from this computer. A new model
        usually needs a newer CLI.
      </p>
      <ul className="mb-3 divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs">
        {PARTS.map(([part, label, about]) => (
          <li key={part} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <div className="min-w-0">
              <div className="text-sm font-medium">{label}</div>
              <div className="text-xs text-muted-foreground">{about}</div>
            </div>
            <div className="shrink-0 text-right font-mono text-xs">
              {now?.installed[part] ?? '…'}
              {now && latest && latest[part] !== now.installed[part] && (
                <div className="text-primary">→ {latest[part]}</div>
              )}
              {now && now.tested[part] !== now.installed[part] && (
                <div className="font-sans text-muted-foreground">tested: {now.tested[part]}</div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {building && (
        <p className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />
          Building the sandbox. This takes a few minutes.
        </p>
      )}
      {now?.image === 'failed' && (
        <p className="mb-3 text-sm text-destructive">
          The sandbox didn't build. Check that Docker is running.
        </p>
      )}
      {latest && now && !newer && !building && (
        <p className="mb-3 text-sm text-muted-foreground">The newest versions are installed.</p>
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
            Back to tested versions
          </button>
        )}
      </div>
    </section>
  );
}
