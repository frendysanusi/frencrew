import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { Check, LoaderCircle, Square, Trash2, X } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Streamdown } from 'streamdown';
import type { Thread, ThreadOptions, TimelineItem } from '../shared/types.ts';
import { api, useStore } from './client.ts';

const field = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';
const pre = 'max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-mono text-xs';

function Composer(props: {
  disabled?: boolean;
  autoFocus?: boolean;
  sendLabel?: string;
  placeholder: string;
  onSend: (text: string) => Promise<void>;
  children?: ReactNode;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const blocked = props.disabled || sending || !text.trim();

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (blocked) return;
    setSending(true);
    setError('');
    try {
      await props.onSend(text);
      setText('');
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
      className="rounded-lg border border-border bg-background p-2 focus-within:border-accent"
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
      <div className="flex flex-wrap items-center gap-2">
        {props.children}
        {error ? (
          <span className="text-sm text-red-600">{error}</span>
        ) : (
          <span className="text-xs text-muted-foreground">Enter to send, Shift+Enter for a new line</span>
        )}
        <button
          type="submit"
          disabled={blocked}
          className="ml-auto rounded-md bg-accent px-3 py-1.5 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {props.sendLabel ?? 'Send'}
        </button>
      </div>
    </form>
  );
}

export function AssistantPage() {
  const navigate = useNavigate();
  const [options, setOptions] = useState<ThreadOptions | null>(null);
  const [error, setError] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');

  useEffect(() => {
    api<ThreadOptions>('GET', '/api/threads/options').then(setOptions, (e: Error) => setError(e.message));
  }, []);

  const start = async (text: string) => {
    const thread = await api<Thread>('POST', '/api/threads', {
      text,
      model: model || options?.models[0]?.value,
      effort: effort || null,
    });
    await navigate({ to: '/assistant/$threadId', params: { threadId: thread.id } });
  };

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col justify-center gap-4 p-8">
      <h1 className="text-lg font-semibold">New conversation</h1>
      <p className="text-sm text-muted-foreground">
        Claude works in its own sandbox with an empty workspace, and can run anything inside it.
      </p>
      {error && (
        <p className="text-sm text-red-600">
          {error}{' '}
          <Link to="/settings" className="underline">
            Open Settings
          </Link>
        </p>
      )}
      <Composer placeholder="Ask Claude anything" autoFocus disabled={!options} onSend={start}>
        {options ? (
          <>
            <select
              aria-label="Model"
              className={field}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {options.models.map((m) => (
                <option key={m.value} value={m.value} title={m.description}>
                  {m.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Reasoning level"
              className={field}
              value={effort}
              onChange={(e) => setEffort(e.target.value)}
            >
              {options.efforts.map((e) => (
                <option key={e.value} value={e.value === 'default' ? '' : e.value}>
                  {e.value === 'default' ? 'Default reasoning' : `Reasoning: ${e.name}`}
                </option>
              ))}
            </select>
          </>
        ) : (
          !error && (
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
              Asking Claude for its models. This takes a few seconds after a restart.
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
                ? 'text-red-600'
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

function Item({ item }: { item: TimelineItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="mt-4 ml-auto flex max-w-[85%] flex-col items-end gap-1 first:mt-0">
          <div
            className={`max-w-full whitespace-pre-wrap wrap-anywhere rounded-2xl bg-muted px-4 py-2.5 text-sm leading-relaxed ${item.state ? 'opacity-60' : ''}`}
          >
            {item.text}
          </div>
          {item.state && (
            <span className="text-xs text-muted-foreground">
              {item.state === 'queued' ? 'Queued. Sent when Claude finishes.' : 'Not sent'}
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
        <p className={`text-sm ${item.error ? 'text-red-600' : 'text-muted-foreground'}`}>{item.text}</p>
      );
  }
}

// Queued messages are shown under the turn they are waiting for.
const queued = (item: TimelineItem) => item.kind === 'user' && item.state === 'queued';

export function ThreadPage() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  const navigate = useNavigate();
  const thread = useStore((s) => s.threads.find((t) => t.id === threadId));
  const items = useStore((s) => s.timelines[threadId]);
  const loadError = useStore((s) => s.loadError);
  const loadThread = useStore((s) => s.loadThread);
  const scroller = useRef<HTMLDivElement>(null);
  // Follows the answer as it grows, unless the reader has scrolled up.
  const following = useRef(true);
  const working = thread?.status === 'working';
  const [stopError, setStopError] = useState('');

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
  }, [items, working]);

  if (items === null) {
    return <p className="p-8 text-sm text-muted-foreground">This conversation no longer exists.</p>;
  }
  if (!items && loadError) return <p className="p-8 text-sm text-red-600">{loadError}</p>;
  const remove = async () => {
    if (!confirm('Delete this conversation and its sandbox? This cannot be undone.')) return;
    await api('DELETE', `/api/threads/${threadId}`);
    await navigate({ to: '/assistant' });
  };
  const send = async (text: string) => {
    await api('POST', `/api/threads/${threadId}/messages`, { text });
    following.current = true;
  };

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-6 py-3">
          <h1 className="truncate font-semibold">{thread?.title ?? '…'}</h1>
          <span className="shrink-0 text-xs text-muted-foreground">
            {thread &&
              [thread.model, thread.effort && `${thread.effort} reasoning`].filter(Boolean).join(' · ')}
          </span>
          <button
            type="button"
            onClick={remove}
            title="Delete conversation"
            aria-label="Delete conversation"
            className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </header>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="flex-1 overflow-auto [scrollbar-gutter:stable_both-edges]"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
          {items
            ?.filter((item) => !queued(item))
            .map((item) => (
              <Item key={item.id} item={item} />
            ))}
          {working && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
              {thread?.waiting
                ? 'Waiting for a free sandbox. Three others are working.'
                : 'Claude is working…'}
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
              {stopError && <span className="text-red-600">{stopError}</span>}
            </p>
          )}
          {items?.filter(queued).map((item) => (
            <Item key={item.id} item={item} />
          ))}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-6 pt-2 pb-5">
        <Composer
          placeholder={working ? 'Add to the queue' : 'Reply'}
          sendLabel={working ? 'Queue' : 'Send'}
          disabled={!items}
          onSend={send}
        />
      </div>
    </div>
  );
}
