import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { Check, FileDiff, LoaderCircle, Paperclip, Square, Trash2, X } from 'lucide-react';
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
import { Streamdown } from 'streamdown';
import type {
  Branches,
  Cli,
  Project,
  RequestAnswer,
  Thread,
  ThreadOptions,
  TimelineItem,
} from '../shared/types.ts';
import { ApiError, api, upload, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { DiffPanel } from './diff.tsx';
import { SIGN_IN, SignInCard, SignInDialog } from './signin.tsx';

// Loaded when a terminal is first opened: it brings the terminal emulator with it.
const TerminalView = lazy(() => import('./terminal.tsx'));

const MAX_FILES = 10;
const MAX_FILE = 25 * 2 ** 20;

const field = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';
const pre = 'max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-mono text-xs';

function Composer(props: {
  disabled?: boolean;
  autoFocus?: boolean;
  sendLabel?: string;
  placeholder: string;
  onSend: (text: string, attachments: string[]) => Promise<void>;
  children?: ReactNode;
}) {
  const [text, setText] = useState('');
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
      className="rounded-lg border border-border bg-background p-2 focus-within:border-primary"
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
        <button
          type="button"
          title="Attach files. They are copied into the workspace, under attachments/."
          aria-label="Attach files"
          disabled={props.disabled || sending}
          onClick={() => picker.current?.click()}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <Paperclip size={16} />
        </button>
        {props.children}
        {error ? (
          <span className="text-sm text-destructive">{error}</span>
        ) : (
          <span className="text-xs text-muted-foreground">Enter to send, Shift+Enter for a new line</span>
        )}
        <button
          type="submit"
          disabled={blocked}
          className="ml-auto rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          {props.sendLabel ?? 'Send'}
        </button>
      </div>
    </form>
  );
}

// What each CLI is called where the page speaks of it.
export const WHO = { claude: 'Claude', codex: 'Codex' };

// `locked`: a Codex conversation, which has full access and nothing else.
// `unattended`: an automation's run, where nobody is there to be asked.
function AccessPicker(props: {
  value: Thread['approvals'];
  locked?: boolean;
  unattended?: boolean;
  onChange: (value: Thread['approvals']) => unknown;
}) {
  const [error, setError] = useState('');
  if (props.locked) {
    return (
      <select
        aria-label="Access"
        disabled
        value="full"
        title="Codex cannot ask before it acts inside a sandbox, so its conversations always have full access there. Files and Network settings still apply."
        className={`${field} max-w-full disabled:cursor-not-allowed disabled:opacity-60`}
      >
        <option value="full">Full access (always, for Codex)</option>
      </select>
    );
  }
  return (
    <>
      <select
        aria-label="Access"
        title="Ask first: Claude asks before it changes or runs anything. Auto: Claude asks only for what it judges risky. Full access: it never asks. All three stay inside the sandbox."
        className={field}
        value={props.value}
        onChange={async (e) => {
          setError('');
          try {
            await props.onChange(e.target.value as Thread['approvals']);
          } catch (failure) {
            setError((failure as Error).message);
          }
        }}
      >
        {!props.unattended && <option value="ask">Ask first</option>}
        <option value="auto">Auto</option>
        <option value="full">Full access</option>
      </select>
      {error && <span className="text-sm text-destructive">{error}</span>}
    </>
  );
}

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

// What a conversation starts with, as picked. `model` names its CLI too: `codex:gpt-…` or `claude:…`.
export type Picked = {
  model: string;
  effort: string;
  approvals: Thread['approvals'];
  files: Thread['files'];
  network: Thread['network'];
};
export const PICKED: Picked = {
  model: '',
  effort: '',
  approvals: 'ask',
  files: 'read_write',
  network: 'open',
};

// What the picks come to with the models the CLIs offer now. Nothing picked is the first model.
export function settle(options: ThreadOptions | null, picked: Picked) {
  const key =
    picked.model ||
    (options?.models[0] ? `claude:${options.models[0].value}` : `codex:${options?.codex?.models[0]?.value}`);
  const harness = options && key.startsWith('codex:') ? 'codex' : 'claude';
  const cli = harness === 'codex' ? options?.codex : options;
  const model = key.slice(harness.length + 1);
  // Some models take fewer reasoning levels than their CLI lists.
  const takes = cli?.models.find((m) => m.value === model)?.efforts;
  const efforts = (cli?.efforts ?? []).filter((e) => !takes || takes.includes(e.value));
  const effort = efforts.some((e) => e.value === picked.effort) ? picked.effort : '';
  return { key, harness, model, efforts, effort } as const;
}

// The pickers for a model and its settings: where a conversation starts, and in an automation.
export function SettingsPickers(props: {
  options: ThreadOptions;
  value: Picked;
  unattended?: boolean;
  onChange: (value: Picked) => void;
}) {
  const { options, value } = props;
  const { key, harness, model, efforts, effort } = settle(options, value);
  const set = (change: Partial<Picked>) => props.onChange({ ...value, ...change });
  const groups = [
    ['claude', 'Claude', options.models],
    ['codex', 'Codex (OpenAI)', options.codex?.models ?? []],
  ] as const;
  const listed = groups.some(([cli, , models]) => cli === harness && models.some((m) => m.value === model));
  return (
    <>
      <select
        aria-label="Model"
        className={field}
        value={key}
        onChange={(e) => set({ model: e.target.value })}
      >
        {!listed && <option value={key}>{model} (not offered now)</option>}
        {groups.map(
          ([cli, label, models]) =>
            models.length > 0 && (
              <optgroup key={cli} label={label}>
                {models.map((m) => (
                  <option key={m.value} value={`${cli}:${m.value}`} title={m.description}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            ),
        )}
      </select>
      <select
        aria-label="Reasoning level"
        className={field}
        value={effort}
        onChange={(e) => set({ effort: e.target.value })}
      >
        {!efforts.some((e) => e.value === 'default') && <option value="">Default reasoning</option>}
        {efforts.map((e) => (
          <option key={e.value} value={e.value === 'default' ? '' : e.value}>
            {e.value === 'default' ? 'Default reasoning' : `Reasoning: ${e.name}`}
          </option>
        ))}
      </select>
      <AccessPicker
        value={value.approvals}
        locked={harness === 'codex'}
        unattended={props.unattended}
        onChange={(approvals) => set({ approvals })}
      />
      <select
        aria-label="Files"
        title="Read-only: nothing in the workspace can be changed. Set once, when the conversation starts."
        className={field}
        value={value.files}
        onChange={(e) => set({ files: e.target.value as Thread['files'] })}
      >
        <option value="read_write">Files: read-write</option>
        <option value="read_only">Files: read-only</option>
      </select>
      <select
        aria-label="Network"
        title="Offline: the sandbox reaches the servers of Claude and Codex and nothing else. Set once, when the conversation starts."
        className={field}
        value={value.network}
        onChange={(e) => set({ network: e.target.value as Thread['network'] })}
      >
        <option value="open">Network: open</option>
        <option value="offline">Network: offline</option>
      </select>
    </>
  );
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

// The form that starts a conversation: in the Assistant, or on a branch of a project.
// `home`: on the start page, which has a heading of its own around it.
export function NewThread({ project, home }: { project?: Project; home?: boolean }) {
  const navigate = useNavigate();
  const [branches, setBranches] = useState<Branches | null>(null);
  const [branch, setBranch] = useState('');
  const { options, error, signedOut, reload: loadOptions } = useThreadOptions();
  const [signingIn, setSigningIn] = useState<Cli | null>(null);
  const [branchError, setBranchError] = useState('');
  const [picked, setPicked] = useState(PICKED);

  // Keyed by the id: the project object is replaced whenever the list is read again.
  const projectId = project?.id;
  useEffect(() => {
    if (!projectId) return;
    api<Branches>('GET', `/api/projects/${projectId}/branches`).then(
      (found) => {
        setBranches(found);
        setBranch(found.current ?? found.branches[0] ?? '');
      },
      (e: Error) => setBranchError(e.message),
    );
  }, [projectId]);
  const empty = branches?.branches.length === 0;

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
      ...(project && { projectId: project.id, branch }),
    });
    await navigate(threadLink(thread));
  };

  return (
    <div
      className={
        home ? 'flex flex-col gap-4' : 'mx-auto flex h-full max-w-3xl flex-col justify-center gap-4 p-8'
      }
    >
      {!home && <h1 className="text-lg font-semibold">{project ? project.name : 'New conversation'}</h1>}
      <p className="text-sm text-muted-foreground">
        {project ? (
          <>
            {who} works on a copy of the branch you pick, at its last commit, inside its own sandbox.{' '}
            <span className="break-all font-mono text-xs">{project.path}</span> is never changed, and files
            you have not committed are not copied.
          </>
        ) : (
          `${who} works in its own sandbox with an empty workspace.`
        )}{' '}
        {harness === 'codex'
          ? 'Codex cannot ask before it acts there, so it always has full access inside the sandbox.'
          : 'With Ask first, it asks before it changes or runs anything.'}
      </p>
      {branchError && <p className="text-sm text-destructive">{branchError}</p>}
      {empty && (
        <p className="text-sm text-destructive">
          This repo has no branch with a commit yet. Commit something first.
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
        disabled={!options || (!!project && !branch)}
        onSend={start}
      >
        {options ? (
          <>
            {project && branches && !empty && (
              <select
                aria-label="Branch"
                title="The branch the work starts from. It goes on a new branch inside the sandbox."
                className={`${field} max-w-48`}
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              >
                {branches.branches.map((name) => (
                  <option key={name} value={name}>
                    Branch: {name}
                  </option>
                ))}
              </select>
            )}
            <SettingsPickers options={options} value={picked} onChange={setPicked} />
            {(['claude', 'codex'] as const).map(
              (other) =>
                (other === 'claude' ? options.models.length === 0 : !options.codex) && (
                  <button
                    key={other}
                    type="button"
                    className="cursor-pointer text-sm text-primary underline"
                    onClick={() => setSigningIn(other)}
                  >
                    Sign in to {SIGN_IN[other].label} for its models
                  </button>
                ),
            )}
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
    </div>
  );
}

function ToolCard({ item }: { item: Extract<TimelineItem, { kind: 'tool' }> }) {
  const Icon = item.status === 'completed' ? Check : item.status === 'failed' ? X : LoaderCircle;
  const running = item.status === 'pending' || item.status === 'in_progress';
  const output = item.output ?? item.text;
  return (
    <details className="rounded-md border border-border text-sm [details+&]:-mt-2">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
        <Icon
          size={14}
          aria-label={item.status}
          className={
            running
              ? 'animate-spin text-muted-foreground'
              : item.status === 'failed'
                ? 'text-destructive'
                : 'text-muted-foreground'
          }
        />
        <span className="truncate font-mono text-xs">{item.title}</span>
      </summary>
      <div className="flex flex-col gap-2 border-t border-border p-3">
        {item.diffs?.map((diff) => (
          <div key={diff.path}>
            <div className="mb-1 font-mono text-xs text-muted-foreground">{diff.path}</div>
            <pre className={pre}>{diff.newText}</pre>
          </div>
        ))}
        {/* A command is already the card's title, and an edit shows as its diff. */}
        {!item.diffs && item.tool !== 'execute' && item.input && <pre className={pre}>{item.input}</pre>}
        {!item.diffs && !output && (item.tool === 'execute' || !item.input) && (
          <span className="text-xs text-muted-foreground">{running ? 'Running…' : 'No output.'}</span>
        )}
        {output && <pre className={pre}>{output}</pre>}
      </div>
    </details>
  );
}

const button = 'rounded-md border border-border px-3 py-1 text-sm hover:bg-muted disabled:opacity-50';
const primary = 'rounded-md bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-50';

// A card Claude waits on: leave to act, or questions. Once answered it is one quiet line.
function RequestCard({
  threadId,
  item,
}: {
  threadId: string;
  item: Extract<TimelineItem, { kind: 'request' }>;
}) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [picked, setPicked] = useState<Record<string, string | string[]>>({});

  if (item.answer !== undefined) {
    const answered = item.questions && item.answer !== 'Skipped' && item.answer !== 'No answer';
    return (
      <p className="-mt-2 text-xs text-muted-foreground">
        {answered && 'You answered: '}
        {item.answer}
      </p>
    );
  }
  const send = async (body: RequestAnswer) => {
    setSending(true);
    setError('');
    try {
      await api('POST', `/api/threads/${threadId}/requests/${item.id}`, body);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };
  const card = 'rounded-md border border-amber-500/60 bg-amber-500/5 p-3 text-sm';

  if (item.options) {
    const always = item.options.find((o) => o.kind === 'allow_always');
    // Short labels only when each says one thing. Otherwise Claude's own words tell the choices apart.
    const kinds = item.options.map((o) => o.kind);
    const plain = new Set(kinds).size === kinds.length;
    const label = (o: { name: string; kind: string }) =>
      !plain
        ? o.name
        : o.kind === 'allow_once'
          ? 'Allow'
          : o.kind === 'allow_always'
            ? 'Always allow'
            : o.kind.startsWith('reject')
              ? 'Deny'
              : o.name;
    return (
      <div className={card}>
        <p className="font-medium">Allow Claude to do this?</p>
        <p className="mt-1 whitespace-pre-wrap wrap-anywhere font-mono text-xs">{item.title}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {item.options.map((o) => (
            <button
              key={o.id}
              type="button"
              disabled={sending}
              onClick={() => send({ optionId: o.id })}
              className={o.kind === 'allow_once' ? primary : button}
            >
              {label(o)}
            </button>
          ))}
          {error && <span className="text-destructive">{error}</span>}
        </div>
        {plain && always && (
          <p className="mt-2 text-xs text-muted-foreground">
            Always allow, in Claude's words: "{always.name}"
          </p>
        )}
      </div>
    );
  }

  const set = (key: string, value: string | string[]) => setPicked((p) => ({ ...p, [key]: value }));
  const answers = Object.fromEntries(Object.entries(picked).filter(([, value]) => value.length > 0));
  return (
    <form
      className={`${card} flex flex-col gap-4`}
      onSubmit={(e) => {
        e.preventDefault();
        void send({ answers });
      }}
    >
      {item.questions?.map((q) => {
        const chosen = picked[q.key];
        return (
          <fieldset key={q.key} className="flex flex-col gap-1.5">
            <legend className="mb-1.5 font-medium">{q.text || item.title}</legend>
            {q.options.map((o) => (
              <label key={o.label} className="flex cursor-pointer items-baseline gap-2">
                <input
                  type={q.multi ? 'checkbox' : 'radio'}
                  name={`${item.id}-${q.key}`}
                  checked={q.multi ? Array.isArray(chosen) && chosen.includes(o.label) : chosen === o.label}
                  onChange={(e) => {
                    if (!q.multi) return set(q.key, o.label);
                    const before = Array.isArray(chosen) ? chosen : [];
                    set(q.key, e.target.checked ? [...before, o.label] : before.filter((l) => l !== o.label));
                  }}
                />
                <span>
                  {o.label}
                  {o.description && o.description !== o.label && (
                    <span className="text-muted-foreground"> · {o.description}</span>
                  )}
                </span>
              </label>
            ))}
            <input
              type="text"
              aria-label={`Your own answer to: ${q.text || item.title}`}
              placeholder="Or type your own answer"
              maxLength={2000}
              className={`${field} mt-1`}
              onChange={(e) => set(`${q.key}_custom`, e.target.value)}
            />
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={sending || !Object.keys(answers).length} className={primary}>
          Answer
        </button>
        <button type="button" disabled={sending} onClick={() => send({})} className={button}>
          Skip
        </button>
        {error && <span className="text-destructive">{error}</span>}
      </div>
    </form>
  );
}

function Item({ item, threadId }: { item: TimelineItem; threadId: string }) {
  switch (item.kind) {
    case 'request':
      return <RequestCard threadId={threadId} item={item} />;
    case 'user':
      return (
        <div className="mt-4 ml-auto flex max-w-[85%] flex-col items-end gap-1 first:mt-0">
          <div
            className={`max-w-full whitespace-pre-wrap wrap-anywhere rounded-2xl bg-muted px-4 py-2.5 text-sm leading-relaxed ${item.state ? 'opacity-60' : ''}`}
          >
            {item.text}
          </div>
          {item.files?.map((name) => (
            <span key={name} className="flex max-w-full items-center gap-1 text-xs text-muted-foreground">
              <Paperclip size={12} aria-hidden className="shrink-0" />
              <span className="truncate">{name}</span>
            </span>
          ))}
          {item.state && (
            <span className="text-xs text-muted-foreground">
              {item.state === 'queued' ? 'Queued. Sent when the current turn finishes.' : 'Not sent'}
            </span>
          )}
        </div>
      );
    case 'assistant':
      return (
        <div className="text-sm leading-relaxed">
          <Streamdown>{item.text}</Streamdown>
        </div>
      );
    case 'tool':
      return <ToolCard item={item} />;
    case 'notice':
      return (
        <p className={`text-sm ${item.error ? 'text-destructive' : 'text-muted-foreground'}`}>{item.text}</p>
      );
  }
}

// Queued messages are shown under the turn they are waiting for.
const queued = (item: TimelineItem) => item.kind === 'user' && item.state === 'queued';

// A request sits right under the tool card it is about, whatever arrived in between.
function ordered(items: TimelineItem[]) {
  const about = (item: TimelineItem) =>
    item.kind === 'request' && items.some((i) => i.kind === 'tool' && i.id === item.toolId)
      ? item.toolId
      : null;
  return items
    .filter((item) => !queued(item) && !about(item))
    .flatMap((item) => [item, ...items.filter((i) => about(i) === item.id)]);
}

export function ThreadPage() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  const navigate = useNavigate();
  const thread = useStore((s) => s.threads.find((t) => t.id === threadId));
  const project = useStore((s) => s.projects.find((p) => p.id === thread?.projectId));
  const items = useStore((s) => s.timelines[threadId]);
  const loadError = useStore((s) => s.loadError);
  const loadThread = useStore((s) => s.loadThread);
  const scroller = useRef<HTMLDivElement>(null);
  // Follows the answer as it grows, unless the reader has scrolled up.
  const following = useRef(true);
  const asking = thread?.status === 'needs_you';
  const working = thread?.status === 'working' || asking;
  const [stopError, setStopError] = useState('');
  const terminal = thread?.terminal ?? false;
  const who = WHO[thread?.harness ?? 'claude'];
  const [changes, setChanges] = useState(false);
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
    // Also when the chat is shown again after the terminal: hiding it lost its place.
  }, [items, working, terminal]);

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
        : { to: '/assistant' },
    );
  };
  const send = async (text: string, attachments: string[]) => {
    await api('POST', `/api/threads/${threadId}/messages`, { text, attachments });
    following.current = true;
  };

  return (
    <div className="flex h-full">
      {/* Side by side there is room for both only on a wide window. On a narrow one the changes take its place. */}
      <div className={`flex h-full min-w-0 flex-1 flex-col ${changes ? 'max-lg:hidden' : ''}`}>
        <header className="border-b border-border">
          <div className="mx-auto flex max-w-3xl items-center gap-3 px-6 py-3">
            <h1 className="min-w-24 truncate font-semibold">{thread?.title ?? '…'}</h1>
            <span className="shrink-[3] truncate text-xs text-muted-foreground">
              {thread &&
                [
                  thread.projectId && (project?.name ?? 'project'),
                  thread.branch && `from ${thread.branch}`,
                  thread.harness === 'codex' ? `Codex · ${thread.model}` : thread.model,
                  thread.effort && `${thread.effort} reasoning`,
                  thread.files === 'read_only' && 'read-only',
                  thread.network === 'offline' && 'offline',
                ]
                  .filter(Boolean)
                  .join(' · ')}
            </span>
            {switchError && <span className="shrink-0 text-xs text-destructive">{switchError}</span>}
            <fieldset
              aria-label="View"
              disabled={!thread || switching}
              className="ml-auto flex shrink-0 rounded-md border border-border p-0.5 text-xs"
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
                onClick={() => setChanges(!changes)}
                aria-pressed={changes}
                title="What this conversation changed in the repo"
                className={`flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:text-foreground ${changes ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'}`}
              >
                <FileDiff size={12} aria-hidden />
                Diff
              </button>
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
            <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
              {ordered(items ?? []).map((item) => (
                <Item key={item.id} item={item} threadId={threadId} />
              ))}
              {working && (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  {!asking && <LoaderCircle size={14} className="animate-spin" aria-hidden />}
                  {asking
                    ? `${who} is waiting for your answer.`
                    : thread?.waiting
                      ? 'Waiting for a free sandbox. Three others are working.'
                      : `${who} is working…`}
                  <button
                    type="button"
                    onClick={() => {
                      setStopError('');
                      api('POST', `/api/threads/${threadId}/stop`).catch((error) =>
                        setStopError(`Couldn't stop: ${(error as Error).message}`),
                      );
                    }}
                    className="ml-2 flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted"
                  >
                    <Square size={10} aria-hidden className="fill-current" />
                    Stop
                  </button>
                  {stopError && <span className="text-destructive">{stopError}</span>}
                </p>
              )}
              {items?.filter(queued).map((item) => (
                <Item key={item.id} item={item} threadId={threadId} />
              ))}
            </div>
          </div>
          <div className="mx-auto w-full max-w-3xl px-6 pt-2 pb-5">
            <Composer
              // A draft and its files belong to one conversation.
              key={threadId}
              placeholder={working ? 'Add to the queue' : 'Reply'}
              sendLabel={working ? 'Queue' : 'Send'}
              disabled={!items}
              onSend={send}
            >
              {thread && (
                <AccessPicker
                  value={thread.approvals}
                  locked={thread.harness === 'codex'}
                  onChange={(approvals) => api('PATCH', `/api/threads/${threadId}`, { approvals })}
                />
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
          working={working}
          terminal={!!thread.terminal}
          onClose={() => setChanges(false)}
        />
      )}
    </div>
  );
}
