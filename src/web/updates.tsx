import { LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ImagePart, ImageSize, SandboxVersions, Versions } from '../shared/types.ts';
import { BROWSER_ABOUT, defaultBrowser, SETTINGS, setDefaultBrowser } from './browser.ts';
import { api } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { Choice } from './pickers.tsx';
import { ago } from './sidebar.tsx';
import { primary, secondary } from './signin.tsx';

const PARTS: [keyof Versions, string][] = [
  ['CLAUDE_CODE', 'Claude Code'],
  ['CLAUDE_ACP', 'Claude adapter'],
  ['CODEX', 'Codex'],
  ['CODEX_ACP', 'Codex adapter'],
];
const same = (a: Versions, b: Versions) => PARTS.every(([part]) => a[part] === b[part]);

// The CLIs inside the sandbox image: what is installed, and a way to update them or undo the
// last update.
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
  const build = async (how: 'update' | 'rollback') => {
    const sure = await confirmAction(
      how === 'update'
        ? {
            title: 'Update sandbox?',
            text: "This takes a few minutes. Running conversations aren't interrupted. You can roll back afterwards.",
            action: 'Update',
          }
        : {
            title: 'Roll back to the previous version?',
            text: "This takes a few minutes. Running conversations aren't interrupted.",
            action: 'Roll back',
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

  // What the image weighs. Read again whenever a build ends.
  const [size, setSize] = useState<ImageSize | null>(null);
  const state = now?.image;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the image's state changes
  useEffect(() => {
    api<ImageSize>('GET', '/api/sandbox/tools').then(setSize, () => {});
  }, [state]);
  // Either way the image is built again, which the page then waits for.
  const rebuild = async (method: 'POST' | 'DELETE', path: string, body?: unknown) => {
    setError('');
    try {
      setNow(await api<SandboxVersions>(method, path, body));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  const uninstall = async (part: ImagePart) => {
    const sure = await confirmAction({
      title: `Uninstall ${part.name}?`,
      text: "The sandbox is rebuilt without it, which takes a few minutes. Running conversations aren't interrupted. You can add it again here.",
      action: 'Uninstall',
      destructive: true,
    });
    if (sure) await rebuild('DELETE', `/api/sandbox/tools/${part.id}`);
  };
  const install = (tool: string) => rebuild('POST', '/api/sandbox/tools', { tool });

  const newer = !!now && !!latest && !same(now.installed, latest);
  return (
    <>
      <BrowserSection now={now} onInstall={() => install('browser')} />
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
          {now?.previous && (
            <button type="button" className={secondary} disabled={building} onClick={() => build('rollback')}>
              Roll back
            </button>
          )}
        </div>
        {size && (
          <ImageBreakdown size={size} building={building} onUninstall={uninstall} onInstall={install} />
        )}
      </section>
    </>
  );
}

// The browser agents use, and what it may open in a new conversation.
function BrowserSection({
  now,
  onInstall,
}: {
  now: SandboxVersions | null;
  onInstall: () => Promise<boolean>;
}) {
  const [setting, setSetting] = useState(defaultBrowser);
  const [adding, setAdding] = useState(false);
  const building = now?.image === 'building';
  useEffect(() => {
    if (!building) setAdding(false);
  }, [building]);
  return (
    <section aria-label="Browser" className="mt-10">
      <h2 className="mb-1 font-medium">Browser</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Agents use it to open and check web pages. It never gets your Claude, ChatGPT or GitHub login.
      </p>
      {now?.browser && !adding ? (
        <div className="flex flex-col items-start gap-1.5">
          <Choice
            label="Browser"
            value={setting}
            options={SETTINGS}
            onChange={(next) => {
              setDefaultBrowser(next);
              setSetting(next);
            }}
          />
          <p className="text-xs text-muted-foreground">
            {BROWSER_ABOUT[setting]} You can change it for each new conversation.
          </p>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <button
            type="button"
            className={primary}
            disabled={now?.image !== 'ready'}
            onClick={() => void onInstall().then(setAdding)}
          >
            {adding ? 'Adding…' : 'Add browser'}
          </button>
          <span className="text-xs text-muted-foreground">
            {adding ? 'This takes a few minutes.' : 'About 800 MB'}
          </span>
        </div>
      )}
    </section>
  );
}

const bytes = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(2)} GB`
    : n >= 1e6
      ? `${Math.round(n / 1e6)} MB`
      : `${Math.round(n / 1e3)} kB`;

// How often a tool was run, in words.
function used(part: ImagePart, now: number) {
  if (!part.uses) return 'Never used';
  const when = part.lastUsed ? ago(part.lastUsed, now) : '';
  const last = when === 'now' ? ', just now' : when ? `, last ${when} ago` : '';
  return `Used ${part.uses === 1 ? 'once' : part.uses === 2 ? 'twice' : `${part.uses} times`}${last}`;
}

// What the sandbox image weighs and what of, largest first. A tool the user added can be
// uninstalled. Every other part is needed by every sandbox. Below it, what can be added.
function ImageBreakdown(props: {
  size: ImageSize;
  building: boolean;
  onUninstall: (part: ImagePart) => void;
  // Resolves to whether the build was started.
  onInstall: (tool: string) => Promise<boolean>;
}) {
  const { size } = props;
  const [typed, setTyped] = useState('');
  const now = Date.now();
  const parts = [...size.parts].sort((a, b) => b.size - a.size);
  const largest = Math.max(1, ...parts.map((part) => part.size));
  const blocked = props.building || size.size === null;
  return (
    <div className="mt-6">
      <div className="mb-1 flex items-baseline justify-between gap-4">
        <h3 className="text-sm font-medium">Image size</h3>
        <span className="font-mono text-sm">{size.size === null ? '…' : bytes(size.size)}</span>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        One image, shared by every conversation. It holds only the tools you add.
        {size.size !== null &&
          size.disk !== null &&
          size.disk > size.size * 1.05 &&
          ` Docker reports ${bytes(size.disk)} on disk, because it also keeps a packed copy of the image.`}
        {size.since &&
          ` Uses are counted since ${new Date(size.since).toLocaleDateString()}, from the commands agents run in chat.`}
      </p>
      <ul
        aria-label="Image size by part"
        className="divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs"
      >
        {parts.map((part) => (
          <li key={part.id} className="flex items-center gap-4 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2 text-sm">
                <span className="font-medium">{part.name}</span>
                {part.tool && (
                  <span
                    className={`text-xs ${part.uses ? 'text-muted-foreground' : 'text-amber-600 dark:text-amber-400'}`}
                  >
                    {used(part, now)}
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-muted-foreground">{part.about}</div>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                <div
                  className="h-full rounded-full bg-primary/70"
                  style={{ width: `${(part.size / largest) * 100}%` }}
                />
              </div>
            </div>
            <span className="w-20 shrink-0 text-right font-mono text-xs">{bytes(part.size)}</span>
            <span className="w-24 shrink-0 text-right">
              {part.tool ? (
                <button
                  type="button"
                  className={`${secondary} h-7 px-2.5 text-xs`}
                  disabled={blocked}
                  onClick={() => props.onUninstall(part)}
                >
                  Uninstall
                </button>
              ) : (
                <span className="text-xs text-muted-foreground">Required</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <h3 className="mt-6 mb-1 text-sm font-medium">Add a tool</h3>
      <p className="mb-3 text-xs text-muted-foreground">
        Each one is installed into the image, for every conversation. Adding one rebuilds the image, which
        takes a few minutes.
      </p>
      {size.available.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          {size.available.map((tool) => (
            <button
              key={tool.id}
              type="button"
              title={tool.about}
              className={`${secondary} h-7 gap-1 px-2.5 text-xs`}
              disabled={blocked}
              onClick={() => props.onInstall(tool.id)}
            >
              <Plus size={12} aria-hidden />
              {tool.name}
            </button>
          ))}
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void props.onInstall(typed).then((started) => started && setTyped(''));
        }}
      >
        <input
          aria-label="Any language or tool"
          placeholder="Any language: go, rust@1.83, java@21, ruby…"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="min-w-0 flex-1 rounded-md border border-input bg-card/80 px-2.5 py-1.5 font-mono text-xs"
        />
        <button type="submit" className={`${secondary} h-8 px-3 text-xs`} disabled={blocked || !typed.trim()}>
          Add
        </button>
      </form>
    </div>
  );
}
