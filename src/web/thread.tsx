import { Link, useLocation, useNavigate, useParams } from '@tanstack/react-router';
import {
  ArrowUp,
  CircleAlert,
  FileDiff,
  FolderGit2,
  GitBranch,
  Globe,
  LoaderCircle,
  Paperclip,
  Plus,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx';
import type { Cli, Project, ProjectRepo, Thread, ThreadOptions } from '../shared/types.ts';
import { BrowserPanel } from './browser-panel.tsx';
import { ApiError, api, upload, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { DiffPanel } from './diff.tsx';
import {
  ACCESS,
  AccessPicker,
  browserChip,
  fresh,
  ModelPicker,
  SettingsPickers,
  settle,
} from './pickers.tsx';
import { SIGN_IN, SignInCard, SignInDialog } from './signin.tsx';
import { Item, queued, Timeline } from './timeline.tsx';

// Loaded when a terminal is first opened: it brings the terminal emulator with it.
const TerminalView = lazy(() => import('./terminal.tsx'));

const MAX_FILES = 10;
const MAX_FILE = 25 * 2 ** 20;

function Composer(props: {
  disabled?: boolean;
  autoFocus?: boolean;
  sendLabel?: string;
  placeholder: string;
  // What the message starts as.
  text?: string;
  onSend: (text: string, attachments: string[]) => Promise<void>;
  children?: ReactNode;
}) {
  const [text, setText] = useState(props.text ?? '');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const blocked = props.disabled || sending || !text.trim();

  const pick = (picked: File[]) => {
    const big = picked.find((f) => f.size > MAX_FILE);
    const all = [...files, ...picked.filter((f) => f.size <= MAX_FILE)];
    setError(
      big
        ? `${big.name} is over 25 MB.`
        : all.length > MAX_FILES
          ? `Attach at most ${MAX_FILES} files to a message.`
          : '',
    );
    setFiles(all.slice(0, MAX_FILES));
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (blocked) return;
    setSending(true);
    setError('');
    try {
      const ids: string[] = [];
      for (const file of files) ids.push(await upload(file));
      await props.onSend(text, ids);
      setText('');
      setFiles([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) void send(event);
  };

  return (
    <form
      onSubmit={send}
      className="rounded-2xl border bg-card/90 p-3 shadow-sm backdrop-blur transition-shadow focus-within:border-primary/60 focus-within:ring-[3px] focus-within:ring-ring/20"
    >
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={2}
        // biome-ignore lint/a11y/noAutofocus: the page exists to write this message
        autoFocus={props.autoFocus}
        placeholder={props.placeholder}
        aria-label="Message"
        className="field-sizing-content max-h-60 min-h-12 w-full resize-none bg-transparent p-1 text-sm outline-none"
      />
      {files.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5 px-1">
          {files.map((file, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two picked files may share a name
              key={index}
              className="flex max-w-60 items-center gap-1 rounded-md bg-muted py-0.5 pr-1 pl-2 text-xs"
            >
              <span className="truncate" title={file.name}>
                {file.name}
              </span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                disabled={sending}
                onClick={() => setFiles(files.filter((_, i) => i !== index))}
                className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            pick([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Attach files. They are copied into the workspace, under attachments/."
          aria-label="Attach files"
          disabled={props.disabled || sending}
          onClick={() => picker.current?.click()}
          className="cursor-pointer text-muted-foreground"
        >
          <Paperclip />
        </Button>
        {props.children}
        <span className="ml-auto text-xs text-muted-foreground max-md:hidden">
          Enter to send, Shift+Enter for a new line
        </span>
        <Button type="submit" size="sm" disabled={blocked} className="cursor-pointer max-md:ml-auto">
          {props.sendLabel ?? 'Send'}
          <ArrowUp aria-hidden />
        </Button>
      </div>
      {error && <p className="mt-2 px-1 text-sm text-destructive">{error}</p>}
    </form>
  );
}

// What each CLI is called where the page speaks of it.
export const WHO = { claude: 'Claude', codex: 'Codex' };
const STATUS = { working: 'Working', needs_you: 'Needs you', done: 'Done', failed: 'Failed' };

// The models to pick from, read from the CLIs that are signed in. `signedOut`: none is.
export function useThreadOptions() {
  const [options, setOptions] = useState<ThreadOptions | null>(null);
  const [error, setError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  const reload = useCallback(() => {
    api<ThreadOptions>('GET', '/api/threads/options').then(
      (found) => {
        setOptions(found);
        setSignedOut(false);
        setError('');
      },
      (e: Error) => (e instanceof ApiError && e.status === 409 ? setSignedOut(true) : setError(e.message)),
    );
  }, []);
  useEffect(reload, [reload]);
  return { options, error, signedOut, reload };
}

export function AssistantPage() {
  return <NewThread />;
}

export const threadLink = (thread: Pick<Thread, 'id' | 'projectId'>) =>
  thread.projectId
    ? ({
        to: '/projects/$projectId/$threadId',
        params: { projectId: thread.projectId, threadId: thread.id },
      } as const)
    : ({ to: '/assistant/$threadId', params: { threadId: thread.id } } as const);

// Where "New conversation" leads from the page at `pathname`: inside a project, to another
// conversation in that project.
export function newThreadLink(pathname: string, projects: Project[]) {
  const id = /^\/projects\/([^/]+)/.exec(pathname)?.[1];
  const project = projects.find((p) => p.id === id);
  return project
    ? ({
        to: '/projects/$projectId',
        params: { projectId: project.id },
        title: `New conversation in ${project.name}`,
      } as const)
    : ({ to: '/', title: 'New conversation' } as const);
}

export function useNewThreadLink() {
  const { pathname } = useLocation();
  return newThreadLink(
    pathname,
    useStore((s) => s.projects),
  );
}

// The form that starts a conversation: in the Assistant, or on a branch of a project.
// `home`: on the start page, which has a heading of its own around it, and where the project is picked.
export function NewThread(props: { project?: Project; home?: boolean; children?: ReactNode }) {
  const { home } = props;
  const navigate = useNavigate();
  const projects = useStore((s) => s.projects);
  const [chosen, setChosen] = useState('');
  const project = props.project ?? projects.find((p) => p.id === chosen);
  // The project's repos, and the branch picked for each by its place in the project's folder.
  const [repos, setRepos] = useState<ProjectRepo[] | null>(null);
  const [branches, setBranches] = useState<Record<string, string>>({});
  const { options, error, signedOut, reload: loadOptions } = useThreadOptions();
  const [signingIn, setSigningIn] = useState<Cli | null>(null);
  const [branchError, setBranchError] = useState('');
  const [picked, setPicked] = useState(fresh);
  // A message written elsewhere for this project, as from the Inbox. Cleared once it is on the
  // page, so the form is empty the next time.
  const [draft] = useState(() => {
    const waiting = useStore.getState().draft;
    return waiting && waiting.projectId === props.project?.id ? waiting : null;
  });
  useEffect(() => {
    if (draft) useStore.setState({ draft: null });
  }, [draft]);

  // Keyed by the id: the project object is replaced whenever the list is read again.
  const projectId = project?.id;
  useEffect(() => {
    setRepos(null);
    setBranches({});
    setBranchError('');
    if (!projectId) return;
    // An answer for a project that is no longer the one picked is dropped.
    let current = true;
    api<ProjectRepo[]>('GET', `/api/projects/${projectId}/repos`).then(
      (found) => {
        if (!current) return;
        setRepos(found);
        setBranches(
          Object.fromEntries(
            found.flatMap((repo) => {
              // The draft's branch, when this is its repo and the branch is here.
              const asked = draft?.dir === repo.dir ? draft.branch : undefined;
              const start =
                asked && repo.branches.includes(asked) ? asked : (repo.current ?? repo.branches[0]);
              return start ? [[repo.dir, start]] : [];
            }),
          ),
        );
      },
      (e: Error) => current && setBranchError(e.message),
    );
    return () => {
      current = false;
    };
  }, [projectId, draft]);
  // A project is one repo, or a folder of them.
  const one = repos?.length === 1 && repos[0]?.dir === '' ? repos[0] : undefined;
  const cloned = (repos ?? []).filter((repo) => branches[repo.dir]);
  const empty = repos !== null && cloned.length === 0;
  // The branch of the draft's pull request, when the repo here does not have it: the copy would be
  // of another branch.
  const here = repos?.find((repo) => repo.dir === (draft?.dir ?? ''));
  const away = here && !(draft?.branch && here.branches.includes(draft.branch)) ? draft?.pull : undefined;

  const { harness, model, effort } = settle(options, picked);
  const who = WHO[harness];

  const start = async (text: string, attachments: string[]) => {
    const thread = await api<Thread>('POST', '/api/threads', {
      text,
      attachments,
      harness,
      model,
      effort: effort || null,
      approvals: picked.approvals,
      files: picked.files,
      network: picked.network,
      browser: picked.browser,
      ...(project && { projectId: project.id, ...(one ? { branch: branches[''] } : { branches }) }),
    });
    await navigate(threadLink(thread));
  };

  return (
    <div
      className={
        home
          ? 'flex flex-col gap-4'
          : 'mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-4 p-8 max-sm:p-4'
      }
    >
      {!home && <h1 className="text-lg font-semibold">{project ? project.name : 'New conversation'}</h1>}
      {project && (
        <p className="text-sm text-muted-foreground">
          {one || !repos
            ? `${who} works on a copy of the branch you pick, at its last commit.`
            : `${who} works on a copy of the ${cloned.length} git repos in this folder, each at the last commit of its branch. Files outside a repo are not copied.`}{' '}
          {project.remote
            ? 'New commits on the remote reach the copy with your next message.'
            : 'Files you have not committed are not copied. Commits you make later reach the copy with your next message.'}
        </p>
      )}
      {branchError && <p className="text-sm text-destructive">{branchError}</p>}
      {away && (
        <p className="text-sm text-destructive">
          The pull request's branch, {away}, is not in this repo here. Fetch it into the repo first, or {who}{' '}
          works on the branch picked below and not on the pull request's code.
        </p>
      )}
      {empty && (
        <p className="text-sm text-destructive">
          {one ? 'This repo has no' : 'No repo in this folder has a'} branch with a commit yet. Commit
          something first.
        </p>
      )}
      {error && (
        <p className="text-sm text-destructive">
          {error}{' '}
          <Link to="/settings" className="underline">
            Open Settings
          </Link>
        </p>
      )}
      {signedOut && <SignInCard onClose={loadOptions} />}
      {signingIn && (
        <SignInDialog
          cli={signingIn}
          // The sign-in may have finished just before the dialog was closed, so this asks either way.
          onClose={() => {
            setSigningIn(null);
            loadOptions();
          }}
        />
      )}
      <Composer
        placeholder={project ? `What should ${who} do in this repo?` : `Ask ${who} anything`}
        autoFocus
        text={draft?.text}
        disabled={!options || (!!project && cloned.length === 0)}
        onSend={start}
      >
        {options ? (
          <>
            {home && projects.length > 0 && (
              <Select
                value={chosen || 'none'}
                onValueChange={(next) => setChosen(next === 'none' ? '' : next)}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Project"
                  title="The project this conversation works in. Without one it starts with an empty workspace."
                  className="max-w-48 cursor-pointer"
                >
                  <FolderGit2 aria-hidden />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No project</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {project && one && !empty && (
              <BranchPicker
                repo={one}
                value={branches[''] ?? ''}
                onChange={(to) => setBranches({ '': to })}
              />
            )}
            {project && repos && !one && !empty && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label="Repos"
                    title="The git repos in this folder, and the branch each starts from."
                    className="cursor-pointer font-normal"
                  >
                    <GitBranch aria-hidden />
                    {cloned.length === 1 ? '1 repo' : `${cloned.length} repos`}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  collisionPadding={12}
                  className="flex max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-1.5rem)] flex-col gap-2 overflow-y-auto"
                >
                  <p className="text-xs text-muted-foreground">
                    Each repo is copied at its place in the folder, on the branch picked here. The work goes
                    on a new branch inside the sandbox.
                  </p>
                  {repos.map((repo) => (
                    <div key={repo.dir} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-mono text-xs" title={repo.dir}>
                        {repo.dir}
                      </span>
                      {repo.branches.length > 0 ? (
                        <BranchPicker
                          repo={repo}
                          value={branches[repo.dir] ?? ''}
                          onChange={(to) => setBranches({ ...branches, [repo.dir]: to })}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground">no commit yet, left out</span>
                      )}
                    </div>
                  ))}
                </PopoverContent>
              </Popover>
            )}
            <SettingsPickers options={options} value={picked} onChange={setPicked} />
          </>
        ) : (
          !error &&
          !signedOut && (
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
              Asking for the models. This takes a few seconds after a restart.
            </span>
          )
        )}
      </Composer>
      {options && (
        <p className="flex flex-wrap gap-x-4 px-1 text-xs text-muted-foreground">
          {(['claude', 'codex'] as const).map(
            (other) =>
              (other === 'claude' ? options.models.length === 0 : !options.codex) && (
                <button
                  key={other}
                  type="button"
                  className="cursor-pointer text-primary underline-offset-4 hover:underline"
                  onClick={() => setSigningIn(other)}
                >
                  Sign in to {SIGN_IN[other].label} for its models
                </button>
              ),
          )}
        </p>
      )}
      {props.children}
    </div>
  );
}

// The branch a repo's copy starts from.
function BranchPicker(props: { repo: ProjectRepo; value: string; onChange: (branch: string) => void }) {
  return (
    <Select value={props.value} onValueChange={props.onChange}>
      <SelectTrigger
        size="sm"
        aria-label={props.repo.dir ? `Branch of ${props.repo.dir}` : 'Branch'}
        title="The branch the work starts from. It goes on a new branch inside the sandbox."
        className="max-w-48 cursor-pointer"
      >
        <GitBranch aria-hidden />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {props.repo.branches.map((name) => (
          <SelectItem key={name} value={name}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ThreadPage() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  const navigate = useNavigate();
  const thread = useStore((s) => s.threads.find((t) => t.id === threadId));
  const project = useStore((s) => s.projects.find((p) => p.id === thread?.projectId));
  const items = useStore((s) => s.timelines[threadId]);
  const loadError = useStore((s) => s.loadError);
  const loadThread = useStore((s) => s.loadThread);
  const { options } = useThreadOptions();
  const scroller = useRef<HTMLDivElement>(null);
  // Follows the answer as it grows, unless the reader has scrolled up.
  const following = useRef(true);
  const asking = thread?.status === 'needs_you';
  const working = thread?.status === 'working' || asking;
  const [stopError, setStopError] = useState('');
  const terminal = thread?.terminal ?? false;
  const who = WHO[thread?.harness ?? 'claude'];
  const [panel, setPanel] = useState<'changes' | 'browser' | null>(null);
  const changes = panel === 'changes';
  const hasBrowser = !!options?.browser && !!thread && thread.browser !== 'off';
  // The choice stays from one conversation to the next, and not each of them has a browser.
  const browsing = panel === 'browser' && hasBrowser;
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  // The view follows the thread: the terminal is open for every browser, or for none.
  const show = async (view: 'chat' | 'terminal') => {
    if ((view === 'terminal') === terminal || switching) return;
    if (
      view === 'chat' &&
      !(await confirmAction({
        title: 'Close the terminal?',
        text: 'If Claude is working there, it is stopped.',
        action: 'Close terminal',
      }))
    )
      return;
    setSwitching(true);
    setSwitchError('');
    try {
      await api(view === 'terminal' ? 'POST' : 'DELETE', `/api/threads/${threadId}/terminal`, {});
    } catch (error) {
      setSwitchError((error as Error).message);
    }
    setSwitching(false);
  };

  useEffect(() => {
    following.current = true;
    void loadThread(threadId);
  }, [threadId, loadThread]);
  // Seeing a thread is what marks it read, so a hidden tab leaves it unread.
  const unread = thread?.unread;
  const seen = thread?.updatedAt;
  useEffect(() => {
    const read = () => {
      if (unread && document.visibilityState === 'visible') {
        api('POST', `/api/threads/${threadId}/read`, { at: seen }).catch(() => {});
      }
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [threadId, unread, seen]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs whenever the timeline changes
  useEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
    // Also when the chat is shown again after the terminal, or gets another width: it lost its place.
  }, [items, working, terminal, panel]);

  if (items === null) {
    return <p className="p-8 text-sm text-muted-foreground">This conversation no longer exists.</p>;
  }
  if (!items && loadError) return <p className="p-8 text-sm text-destructive">{loadError}</p>;
  const remove = async () => {
    const sure = await confirmAction({
      title: 'Delete this conversation?',
      text: 'Its sandbox and files go with it. This cannot be undone.',
      action: 'Delete',
      destructive: true,
    });
    if (!sure) return;
    await api('DELETE', `/api/threads/${threadId}`);
    await navigate(
      thread?.projectId
        ? { to: '/projects/$projectId', params: { projectId: thread.projectId } }
        : { to: '/' },
    );
  };
  const send = async (text: string, attachments: string[]) => {
    await api('POST', `/api/threads/${threadId}/messages`, { text, attachments });
    following.current = true;
  };

  return (
    <div className="flex h-full">
      {/* Side by side there is room for both only on a wide window. On a narrow one the changes take its place. */}
      {/* A veil over the sky, so a long conversation reads against something calm. */}
      <div
        className={`flex h-full min-w-0 flex-1 flex-col bg-background/70 backdrop-blur-md ${changes || browsing ? 'max-lg:hidden' : ''}`}
      >
        <header className="border-b bg-background/50">
          <div className="mx-auto flex max-w-3xl items-center gap-3 px-6 py-3 max-sm:flex-wrap max-sm:gap-2 max-sm:px-3 max-sm:py-2">
            <div className="min-w-0 flex-1 max-sm:basis-full">
              <h1 className="truncate font-semibold">{thread?.title ?? '…'}</h1>
              {thread && (
                <div className="mt-1 flex items-center gap-1.5 overflow-hidden max-sm:overflow-x-auto">
                  <Badge
                    variant="outline"
                    className={`shrink-0 gap-1.5 font-normal ${thread.status === 'needs_you' ? 'border-amber-500/60 text-amber-600 dark:text-amber-400' : thread.status === 'failed' ? 'border-destructive/50 text-destructive' : ''}`}
                  >
                    {thread.status === 'working' && <LoaderCircle className="animate-spin" aria-hidden />}
                    {STATUS[thread.status]}
                  </Badge>
                  {[
                    thread.projectId &&
                      [project?.name ?? 'project', thread.branch].filter(Boolean).join(' · '),
                    `${WHO[thread.harness]} · ${thread.model}`,
                    thread.effort && `${thread.effort} reasoning`,
                    ACCESS[thread.approvals],
                    thread.files === 'read_only' && 'Read-only',
                    thread.network === 'offline' && 'Offline',
                    options?.browser && browserChip(thread.browser),
                  ]
                    .filter((chip): chip is string => !!chip)
                    .map((chip) => (
                      <Badge key={chip} variant="secondary" className="shrink-0 font-normal">
                        {chip}
                      </Badge>
                    ))}
                </div>
              )}
            </div>
            {switchError && <span className="shrink-0 text-xs text-destructive">{switchError}</span>}
            <fieldset
              aria-label="View"
              disabled={!thread || switching}
              className="flex shrink-0 rounded-lg border bg-card/60 p-0.5 text-xs"
            >
              {(['chat', 'terminal'] as const).map((view) => {
                const on = (view === 'terminal') === terminal;
                const codex = view === 'terminal' && thread?.harness === 'codex';
                const blocked = (view === 'terminal' && !terminal && working) || codex;
                return (
                  <button
                    key={view}
                    type="button"
                    aria-pressed={on}
                    disabled={blocked}
                    title={
                      codex
                        ? 'Not available for Codex conversations yet.'
                        : blocked
                          ? `Wait until ${who} has finished.`
                          : view === 'terminal'
                            ? "Claude's own terminal UI, in this conversation's sandbox."
                            : undefined
                    }
                    onClick={() => show(view)}
                    className={`flex items-center gap-1 rounded px-2 py-1 capitalize disabled:cursor-not-allowed disabled:opacity-50 ${on ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    {view === 'terminal' && switching && !terminal && (
                      <LoaderCircle size={12} className="animate-spin" aria-hidden />
                    )}
                    {view}
                  </button>
                );
              })}
            </fieldset>
            {thread?.projectId && (
              <button
                type="button"
                onClick={() => setPanel(changes ? null : 'changes')}
                aria-pressed={changes}
                title="What this conversation changed in the repo"
                className={`flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:text-foreground ${changes ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'}`}
              >
                <FileDiff size={12} aria-hidden />
                Diff
              </button>
            )}
            {hasBrowser && (
              <button
                type="button"
                onClick={() => setPanel(browsing ? null : 'browser')}
                aria-pressed={browsing}
                className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:text-foreground ${browsing ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'}`}
              >
                <Globe size={12} aria-hidden />
                Browser
              </button>
            )}
            {project && (
              <Link
                to="/projects/$projectId"
                params={{ projectId: project.id }}
                title={`New conversation in ${project.name}`}
                aria-label={`New conversation in ${project.name}`}
                className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Plus size={16} />
              </Link>
            )}
            <button
              type="button"
              onClick={remove}
              title="Delete conversation"
              aria-label="Delete conversation"
              className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </header>
        {terminal && (
          <div className="mx-4 mt-3 flex items-center gap-2 rounded-xl border bg-card/80 px-3 py-2 text-sm shadow-xs">
            <SquareTerminal size={15} className="shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 flex-1">
              Chat is paused while the terminal is open. What {who} does here still shows in Changes.
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="cursor-pointer"
              onClick={() => show('chat')}
            >
              Back to chat
            </Button>
          </div>
        )}
        {terminal && (
          <Suspense fallback={<p className="p-8 text-sm text-muted-foreground">Opening the terminal…</p>}>
            <TerminalView key={threadId} threadId={threadId} />
          </Suspense>
        )}
        {/* Hidden, not removed, while the terminal shows: a draft and its files are still there afterwards. */}
        <div className={terminal ? 'hidden' : 'contents'}>
          <div
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget;
              following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            className="flex-1 overflow-auto [scrollbar-gutter:stable_both-edges]"
          >
            <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6 max-sm:px-3 max-sm:py-4">
              {!items && (
                <div
                  role="status"
                  aria-busy="true"
                  aria-label="Reading the conversation"
                  className="flex flex-col gap-4"
                >
                  <div className="skeleton ml-auto h-14 w-2/3" />
                  <div className="skeleton h-9 w-full" />
                  <div className="skeleton h-4 w-5/6" />
                  <div className="skeleton h-4 w-3/5" />
                </div>
              )}
              <Timeline items={items ?? []} threadId={threadId} />
              {items?.filter(queued).map((item) => (
                <Item key={item.id} item={item} threadId={threadId} />
              ))}
            </div>
          </div>
          <div className="mx-auto w-full max-w-3xl px-6 pt-2 pb-5 max-sm:px-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {working && (
              <div
                className={`mb-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-sm shadow-xs ${asking ? 'border-amber-500/60 bg-amber-500/10' : 'bg-card/80'}`}
              >
                {asking ? (
                  <CircleAlert size={15} className="shrink-0 text-amber-500" aria-hidden />
                ) : (
                  <LoaderCircle size={15} className="shrink-0 animate-spin text-primary" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {asking
                    ? `${who} is waiting for your answer.`
                    : thread?.waiting
                      ? 'Waiting for a free sandbox. Three others are working.'
                      : `${who} is working…`}
                </span>
                {stopError && <span className="text-xs text-destructive">{stopError}</span>}
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="cursor-pointer"
                  onClick={() => {
                    setStopError('');
                    api('POST', `/api/threads/${threadId}/stop`).catch((error) =>
                      setStopError(`Couldn't stop: ${(error as Error).message}`),
                    );
                  }}
                >
                  <Square className="fill-current" aria-hidden />
                  Stop
                </Button>
              </div>
            )}
            <Composer
              // A draft and its files belong to one conversation.
              key={threadId}
              placeholder={working ? 'Add to the queue' : 'Reply'}
              sendLabel={working ? 'Queue' : 'Send'}
              disabled={!items}
              onSend={send}
            >
              {thread && (
                <>
                  <ModelPicker
                    thread={thread}
                    options={options}
                    onChange={(change) => api('PATCH', `/api/threads/${threadId}`, change)}
                  />
                  <AccessPicker
                    value={thread.approvals}
                    locked={thread.harness === 'codex'}
                    onChange={(approvals) => api('PATCH', `/api/threads/${threadId}`, { approvals })}
                  />
                </>
              )}
            </Composer>
          </div>
        </div>
      </div>
      {changes && thread?.projectId && (
        <DiffPanel
          key={threadId}
          threadId={threadId}
          title={thread.title}
          who={who}
          remote={!!project?.remote}
          working={working}
          terminal={!!thread.terminal}
          onClose={() => setPanel(null)}
        />
      )}
      {browsing && (
        <BrowserPanel
          key={threadId}
          threadId={threadId}
          setting={thread.network === 'offline' ? 'local' : thread.browser}
          working={working}
          onClose={() => setPanel(null)}
        />
      )}
    </div>
  );
}
