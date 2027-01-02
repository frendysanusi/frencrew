import {
  Brain,
  Check,
  ChevronDown,
  FilePenLine,
  FileText,
  FolderInput,
  Globe,
  LoaderCircle,
  type LucideIcon,
  Paperclip,
  Search,
  SquareTerminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Streamdown } from 'streamdown';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { RequestAnswer, TimelineItem } from '../shared/types.ts';
import { api, openRequests } from './client.ts';

type Tool = Extract<TimelineItem, { kind: 'tool' }>;
type Request = Extract<TimelineItem, { kind: 'request' }>;

const pre =
  'max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-xs';
// What a tool does, as ACP names it.
const KINDS: Record<string, LucideIcon> = {
  execute: SquareTerminal,
  edit: FilePenLine,
  read: FileText,
  search: Search,
  fetch: Globe,
  browser: Globe,
  think: Brain,
  delete: Trash2,
  move: FolderInput,
};

// Queued messages are shown under the turn they are waiting for.
export const queued = (item: TimelineItem) => item.kind === 'user' && item.state === 'queued';

// A conversation's items, in order. A request about a tool call is shown inside that call's card.
// `waiting`: only what still waits for an answer, each request with the call it is about.
export function Timeline(props: { items: TimelineItem[]; threadId: string; waiting?: boolean }) {
  const { items, threadId } = props;
  // The requests shown inside each tool call's card, worked out once per change to the items.
  const inside = useMemo(() => {
    const found = new Map<string, Request[]>();
    const tools: Tool[] = [];
    for (const item of items) {
      if (item.kind === 'tool') tools.push(item);
      if (item.kind !== 'request') continue;
      // A question does not name its call, which came before it and has the question as its title.
      const asked = [item.title, ...(item.questions ?? []).map((q) => q.text)];
      const tool = item.toolId
        ? items.find((t) => t.kind === 'tool' && t.id === item.toolId)
        : tools.findLast((t) => asked.includes(t.title));
      if (tool) found.set(tool.id, [...(found.get(tool.id) ?? []), item]);
    }
    return found;
  }, [items]);
  const merged = new Set([...inside.values()].flat());
  const asks = (item: TimelineItem) =>
    item.kind === 'tool'
      ? openRequests(inside.get(item.id) ?? []).length > 0
      : openRequests([item]).length > 0;
  return items
    .filter((item) => !queued(item) && !(item.kind === 'request' && merged.has(item)))
    .filter((item) => !props.waiting || asks(item))
    .map((item) =>
      item.kind === 'tool' ? (
        <ToolCard key={item.id} item={item} threadId={threadId} requests={inside.get(item.id) ?? []} />
      ) : (
        <Item key={item.id} item={item} threadId={threadId} />
      ),
    );
}

function ToolCard({ item, threadId, requests }: { item: Tool; threadId: string; requests: Request[] }) {
  const Kind = KINDS[item.tool] ?? Wrench;
  const running = item.status === 'pending' || item.status === 'in_progress';
  const output = item.output ?? item.text;
  const open = requests.filter((r) => r.answer === undefined);
  const answered = requests.filter((r) => r.answer !== undefined).at(-1);
  return (
    <div
      data-tool
      className={`arrive overflow-hidden rounded-xl border bg-card/80 text-sm shadow-xs [[data-tool]+&]:-mt-2 ${open.length ? 'border-amber-500/60' : ''}`}
    >
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2 [&::-webkit-details-marker]:hidden">
          <Kind size={15} className="shrink-0 text-muted-foreground" aria-hidden />
          {/* In full while it is being asked about: what is allowed must be readable to the end. */}
          <span
            className={`min-w-0 flex-1 font-mono text-xs ${open.length ? 'whitespace-pre-wrap wrap-anywhere' : 'truncate'}`}
          >
            {item.title}
          </span>
          {item.diffs && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {item.diffs.length === 1 ? '1 file' : `${item.diffs.length} files`}
            </span>
          )}
          {answered && (
            <Badge variant="secondary" className="max-w-48 shrink-0 font-normal" title={answered.answer}>
              <span className="truncate">{answered.answer}</span>
            </Badge>
          )}
          {running ? (
            <LoaderCircle size={14} className="shrink-0 animate-spin text-primary" aria-label={item.status} />
          ) : item.status === 'failed' ? (
            <X size={14} className="shrink-0 text-destructive" aria-label="failed" />
          ) : (
            <Check size={14} className="shrink-0 text-green-600 dark:text-green-400" aria-label="completed" />
          )}
          <ChevronDown
            size={14}
            className="shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
            aria-hidden
          />
        </summary>
        <div className="flex flex-col gap-2 border-t p-3">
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
      {open.map((request) => (
        <div key={request.id} className="border-t border-amber-500/40 bg-amber-500/5 p-3">
          <RequestBody threadId={threadId} item={request} shown={item.title} />
        </div>
      ))}
    </div>
  );
}

// What an open request asks, and the ways to answer. `shown`: the title of the tool call whose card
// it is inside, which is not said twice.
function RequestBody({ threadId, item, shown }: { threadId: string; item: Request; shown?: string }) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [picked, setPicked] = useState<Record<string, string | string[]>>({});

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
      <div className="flex flex-col gap-2.5">
        <p className="font-medium">Allow this?</p>
        {item.title !== shown && (
          <p className="whitespace-pre-wrap wrap-anywhere font-mono text-xs">{item.title}</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {item.options.map((o) => (
            <Button
              key={o.id}
              type="button"
              size="sm"
              variant={o.kind === 'allow_once' ? 'default' : 'outline'}
              disabled={sending}
              className="cursor-pointer"
              // What "always" covers is Claude's own wording.
              title={plain && o === always ? `Claude's words: "${always.name}"` : undefined}
              onClick={() => send({ optionId: o.id })}
            >
              {label(o)}
            </Button>
          ))}
          {error && <span className="text-destructive">{error}</span>}
        </div>
      </div>
    );
  }

  const set = (key: string, value: string | string[]) => setPicked((p) => ({ ...p, [key]: value }));
  const answers = Object.fromEntries(Object.entries(picked).filter(([, value]) => value.length > 0));
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void send({ answers });
      }}
    >
      {item.questions?.map((q) => {
        const chosen = picked[q.key];
        return (
          <fieldset key={q.key} className="flex flex-col gap-2">
            <legend className={(q.text || item.title) === shown ? 'sr-only' : 'mb-2 font-medium'}>
              {q.text || item.title}
            </legend>
            {q.options.map((o) => (
              <label
                key={o.label}
                className="flex cursor-pointer items-start gap-3 rounded-lg border bg-card/60 px-3 py-2 transition-colors hover:border-primary/50 has-checked:border-primary has-checked:bg-primary/10"
              >
                <input
                  type={q.multi ? 'checkbox' : 'radio'}
                  name={`${item.id}-${q.key}`}
                  className="mt-1 accent-primary"
                  checked={q.multi ? Array.isArray(chosen) && chosen.includes(o.label) : chosen === o.label}
                  onChange={(e) => {
                    if (!q.multi) return set(q.key, o.label);
                    const before = Array.isArray(chosen) ? chosen : [];
                    set(q.key, e.target.checked ? [...before, o.label] : before.filter((l) => l !== o.label));
                  }}
                />
                <span>
                  <span className="block font-medium">{o.label}</span>
                  {o.description && o.description !== o.label && (
                    <span className="block text-xs text-muted-foreground">{o.description}</span>
                  )}
                </span>
              </label>
            ))}
            <input
              type="text"
              aria-label={`Your own answer to: ${q.text || item.title}`}
              placeholder="Or type your own answer"
              maxLength={2000}
              className="rounded-lg border border-input bg-card/60 px-3 py-2 text-sm"
              onChange={(e) => set(`${q.key}_custom`, e.target.value)}
            />
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={sending || !Object.keys(answers).length}
          className="cursor-pointer"
        >
          Answer
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={sending}
          className="cursor-pointer"
          onClick={() => send({})}
        >
          Skip
        </Button>
        {error && <span className="text-destructive">{error}</span>}
      </div>
    </form>
  );
}

export function Item({ item, threadId }: { item: TimelineItem; threadId: string }) {
  switch (item.kind) {
    // A request that is about no tool call: once answered it is one quiet line.
    case 'request':
      if (item.answer !== undefined) {
        const answered = item.questions && item.answer !== 'Skipped' && item.answer !== 'No answer';
        return (
          <p className="text-xs text-muted-foreground">
            {item.title}: {answered && 'you answered '}
            {item.answer}
          </p>
        );
      }
      return (
        <div className="rounded-xl border border-amber-500/60 bg-amber-500/5 p-3 text-sm">
          <RequestBody threadId={threadId} item={item} />
        </div>
      );
    case 'user':
      return (
        <div className="arrive mt-4 ml-auto flex max-w-[85%] flex-col items-end gap-1 first:mt-0">
          <div
            className={`max-w-full whitespace-pre-wrap wrap-anywhere rounded-2xl rounded-br-md border border-primary/20 bg-primary/15 px-4 py-2.5 text-sm leading-relaxed ${item.state ? 'opacity-60' : ''}`}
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
        <div className="arrive text-sm leading-relaxed">
          <Streamdown>{item.text}</Streamdown>
        </div>
      );
    case 'tool':
      return <ToolCard item={item} threadId={threadId} requests={[]} />;
    case 'notice':
      return (
        <p className={`text-sm ${item.error ? 'text-destructive' : 'text-muted-foreground'}`}>{item.text}</p>
      );
  }
}
