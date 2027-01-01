import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, Settings, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import type { Cli, SignInStatus, Thread } from '../shared/types.ts';
import { api, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { SECTIONS } from './sections.ts';
import { SIGN_IN, useSignInStatus } from './signin.tsx';
import { type Theme, useTheme } from './theme.ts';
import { newThreadLink, threadLink, useNewThreadLink } from './thread.tsx';
import { Usage } from './usage.tsx';

const item =
  'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground';
const active = { className: 'bg-accent !text-foreground font-medium' };
// What is shown in the list, in this order. Everything else is Recent.
const GROUPS = [
  ['needs_you', 'Needs you'],
  ['working', 'Working'],
] as const;

// The conversations a list shows. A finished automation run is in the Inbox instead, and an
// archived conversation nowhere else.
export const listed = (threads: Thread[]) =>
  threads.filter((t) => !t.archived && !(t.automationId && (t.status === 'done' || t.status === 'failed')));

// The conversations as the list shows them: by what needs the user first, then newest first.
const groupedBy = (threads: Thread[]) =>
  [
    ...GROUPS.map(([status, label]) => [label, listed(threads).filter((t) => t.status === status)] as const),
    ['Recent', listed(threads).filter((t) => t.status === 'done' || t.status === 'failed')] as const,
  ].filter(([, list]) => list.length > 0);

// The app's mark: three agents working as one crew.
export function BrandMark({ className = 'size-7' }: { className?: string }) {
  return (
    <span
      className={`bg-brand-gradient flex shrink-0 items-center justify-center rounded-lg shadow-sm ${className}`}
    >
      <svg viewBox="0 0 24 24" className="size-[64%]" aria-hidden>
        <title>frencrew</title>
        <path d="M12 6.5 6.5 16.5h11z" fill="none" stroke="white" strokeOpacity="0.55" strokeWidth="1.5" />
        <circle cx="12" cy="6.5" r="3" fill="white" />
        <circle cx="6.5" cy="16.5" r="3" fill="white" />
        <circle cx="17.5" cy="16.5" r="3" fill="white" />
      </svg>
    </span>
  );
}

// How long ago, in a few characters.
export function ago(then: number, now: number) {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 60 / 24)}d`;
}

// The tab's icon, with a dot when a conversation waits for the user.
const favicon = (waiting: boolean) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#1f5fe0"/><stop offset="1" stop-color="#6a5ae0"/></linearGradient></defs><rect width="24" height="24" rx="6" fill="url(#g)"/><circle cx="12" cy="7.5" r="2.6" fill="#fff"/><circle cx="7" cy="16" r="2.6" fill="#fff"/><circle cx="17" cy="16" r="2.6" fill="#fff"/>${waiting ? '<circle cx="19" cy="5" r="5" fill="#f59e0b" stroke="#fff" stroke-width="1.5"/>' : ''}</svg>`,
  )}`;

// `full`: inside the phone's drawer, where it is shown whole at any width.
export function Sidebar({ full }: { full?: boolean }) {
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.loaded);
  const projects = useStore((s) => s.projects);
  const status = useSignInStatus();
  // Under 900px the sidebar is a rail of icons: its words are hidden and its icons centred.
  const narrow = full ? '' : 'max-[900px]:hidden';
  const centred = full ? '' : 'max-[900px]:justify-center';
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const waiting = threads.filter((t) => t.status === 'needs_you').length;
  useEffect(() => {
    document.title = waiting ? `(${waiting}) frencrew` : 'frencrew';
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute('href', favicon(waiting > 0));
  }, [waiting]);

  const grouped = groupedBy(threads);
  const results = threads.filter((t) => t.automationId && t.unread && !t.archived && t.status !== 'working');
  const navigate = useNavigate();
  const { title: newTitle, ...newLink } = useNewThreadLink();
  // Ctrl or ⌘ with K starts a conversation, in the project that is open if one is. Alt with ↑ or ↓ goes through them in the list's order.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // On a Mac, Ctrl with K belongs to the text field. Nothing is left behind an open dialog.
      const mod = MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const plain =
        !event.shiftKey && !event.altKey && !document.querySelector('[role=dialog], [role=alertdialog]');
      if (mod && plain && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        const { title: _title, ...link } = newThreadLink(location.pathname, useStore.getState().projects);
        void navigate(link).then(() => document.querySelector<HTMLElement>('main textarea')?.focus());
        return;
      }
      const typing = (event.target as HTMLElement).closest('input, textarea, select, [contenteditable]');
      // In an open menu or list the arrows move through its choices.
      const choosing = document.querySelector(
        '[role=menu], [role=listbox], [role=dialog], [role=alertdialog]',
      );
      if (!event.altKey || typing || choosing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp'))
        return;
      const order = groupedBy(useStore.getState().threads).flatMap(([, list]) => list);
      const at = order.findIndex((t) => location.pathname.endsWith(t.id));
      const next = order[at + (event.key === 'ArrowDown' ? 1 : -1)] ?? (at < 0 ? order[0] : undefined);
      // Kept from whatever has the focus: on a menu's button, an arrow key would open the menu.
      event.preventDefault();
      event.stopPropagation();
      if (next) void navigate(threadLink(next));
    };
    // Heard first, before the element that has the focus.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [navigate]);

  return (
    <nav
      className={
        full
          ? 'flex h-full w-full flex-col'
          : 'flex w-64 shrink-0 flex-col border-r bg-muted/60 backdrop-blur-xl max-[900px]:w-14 max-sm:hidden'
      }
    >
      <Link
        to="/"
        title="Home"
        className={`flex items-center gap-2 px-4 pt-4 pb-3 ${full ? '' : 'max-[900px]:justify-center max-[900px]:px-0'}`}
      >
        <BrandMark />
        <span className={`text-lg font-semibold tracking-tight ${narrow}`}>frencrew</span>
      </Link>
      <div className={`flex flex-col gap-1 px-3 ${full ? '' : 'max-[900px]:px-2'}`}>
        <Button
          asChild
          className={`mb-2 justify-start ${full ? '' : 'max-[900px]:justify-center max-[900px]:px-0'}`}
        >
          <Link {...newLink} title={newTitle}>
            <Plus aria-hidden />
            <span className={narrow}>New conversation</span>
          </Link>
        </Button>
        {SECTIONS.filter((s) => s.path !== '/settings' && s.path !== '/assistant').map(
          ({ path, label, icon: Icon }) => (
            <Link key={path} to={path} title={label} className={`${item} ${centred}`} activeProps={active}>
              <Icon size={16} aria-hidden />
              <span className={narrow}>{label}</span>
              {path === '/inbox' && results.length > 0 && (
                <span
                  className={`ml-auto rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground ${narrow}`}
                  title={`${results.length} unread`}
                >
                  {results.length}
                </span>
              )}
            </Link>
          ),
        )}
      </div>
      <div className={`mt-4 min-h-0 flex-1 overflow-auto px-3 pb-2 ${narrow}`}>
        {!loaded && (
          <div
            role="status"
            aria-busy="true"
            aria-label="Reading your conversations"
            className="flex flex-col gap-2 px-2"
          >
            <div className="skeleton h-9" />
            <div className="skeleton h-9" />
            <div className="skeleton h-9 w-4/5" />
          </div>
        )}
        {loaded && grouped.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">Your conversations will be listed here.</p>
        )}
        {grouped.map(([label, list]) => (
          <section key={label} className="mb-4">
            <h2 className="mb-1 px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {label} <span className="font-normal">{list.length}</span>
            </h2>
            <div className="flex flex-col gap-0.5">
              {list.map((thread) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  where={projects.find((p) => p.id === thread.projectId)?.name ?? 'Assistant'}
                  now={now}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
      <div className={`mt-auto border-t p-3 ${full ? '' : 'max-[900px]:p-2'}`}>
        <Usage status={status} now={now} full={full} />
        <SettingsMenu status={status} full={full} />
      </div>
    </nav>
  );
}

function ThreadRow({ thread, where, now }: { thread: Thread; where: string; now: number }) {
  const navigate = useNavigate();
  const remove = async () => {
    const sure = await confirmAction({
      title: `Delete "${thread.title}"?`,
      text: 'Its sandbox and files go with it. This cannot be undone.',
      action: 'Delete',
      destructive: true,
    });
    if (!sure) return;
    await api('DELETE', `/api/threads/${thread.id}`);
    // Only away from the conversation that is gone.
    if (location.pathname.endsWith(thread.id)) await navigate({ to: '/' });
  };
  return (
    <div className="group relative">
      <Link
        {...threadLink(thread)}
        title={thread.title}
        className="flex items-center gap-2 rounded-md py-1.5 pr-8 pl-2 hover:bg-accent"
        activeProps={{ className: 'bg-accent' }}
      >
        <StatusDot thread={thread} />
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-sm ${thread.unread ? 'font-semibold' : ''}`}>
            {thread.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {where} · {ago(thread.updatedAt, now)}
          </span>
        </span>
      </Link>
      <button
        type="button"
        aria-label={`Delete ${thread.title}`}
        title="Delete"
        onClick={() => remove().catch((error: Error) => toast.error(`Could not delete it: ${error.message}`))}
        className="absolute top-1/2 right-1 -translate-y-1/2 cursor-pointer rounded-md p-1.5 text-muted-foreground opacity-0 hover:bg-background hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

// Working pulses, Failed and Needs you keep their colour, and a plain dot means unread.
function StatusDot({ thread }: { thread: Thread }) {
  const [label, color] =
    thread.status === 'working'
      ? ['Working', 'animate-pulse bg-primary']
      : thread.status === 'failed'
        ? ['Failed', 'bg-destructive']
        : thread.status === 'needs_you'
          ? ['Needs you', 'bg-amber-500']
          : thread.unread
            ? ['Unread', 'bg-primary']
            : ['Done', 'bg-muted-foreground/30'];
  const name = thread.unread && label !== 'Unread' ? `${label}, unread` : label;
  return (
    <span role="img" aria-label={name} title={name} className={`size-2 shrink-0 rounded-full ${color}`} />
  );
}

const MAC = navigator.platform.startsWith('Mac');
const MOD = MAC ? '⌘' : 'Ctrl';
const SHORTCUTS = [
  [`${MOD} K`, 'New conversation'],
  ['Alt ↓', 'Next conversation'],
  ['Alt ↑', 'Previous conversation'],
] as const;

const THEMES: [Theme, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

// Bottom left: the accounts' state at a glance, and the way to Settings.
function SettingsMenu({ status, full }: { status: SignInStatus | null; full?: boolean }) {
  const narrow = full ? '' : 'max-[900px]:hidden';
  const { theme, setTheme } = useTheme();
  const said = (cli: Cli) =>
    !status
      ? 'checking'
      : status.image !== 'ready'
        ? 'waiting for the sandbox'
        : status[cli]
          ? 'signed in'
          : 'not signed in';
  const dot = (cli: Cli) => (
    <span
      role="img"
      aria-label={`${SIGN_IN[cli].label}: ${said(cli)}`}
      title={`${SIGN_IN[cli].label}: ${said(cli)}`}
      className={`size-2 shrink-0 rounded-full ${status?.image === 'ready' && status[cli] ? 'bg-green-500' : 'bg-muted-foreground/40'}`}
    />
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Settings"
          className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-accent ${full ? '' : 'max-[900px]:justify-center'}`}
        >
          <Settings size={16} aria-hidden />
          <span className={`flex-1 text-left ${narrow}`}>Settings</span>
          <span className={`flex items-center gap-1 ${narrow}`}>
            {dot('claude')}
            {dot('codex')}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuLabel>Accounts</DropdownMenuLabel>
        {(['claude', 'codex'] as const).map((cli) => (
          <DropdownMenuItem key={cli} asChild>
            <Link to="/settings">
              {dot(cli)}
              <span className="flex-1">{SIGN_IN[cli].label}</span>
              <span className="text-xs text-muted-foreground first-letter:uppercase">{said(cli)}</span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as Theme)}>
          {THEMES.map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Keyboard</DropdownMenuLabel>
        {SHORTCUTS.map(([keys, what]) => (
          <div
            key={what}
            className="flex items-center justify-between px-2 py-1 text-sm text-muted-foreground"
          >
            {what}
            <DropdownMenuShortcut>{keys}</DropdownMenuShortcut>
          </div>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/settings">
            <Settings aria-hidden />
            All settings
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
