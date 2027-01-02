import { randomUUID } from 'node:crypto';
import type { Question, TimelineItem } from '../shared/types.ts';
import { browserStep, browserTool } from './browser.ts';

const CAP = 100_000;
export const cap = (text: string) => (text.length > CAP ? `${text.slice(0, CAP)}\n… (cut)` : text);

type Tool = Extract<TimelineItem, { kind: 'tool' }>;
const STATUSES = new Set<string>(['pending', 'in_progress', 'completed', 'failed']);

// The items of one turn that are still changing.
// `message` is the open answer's item id. `parts` counts the items each adapter message became.
// `steps`: for each tool item that is the browser's, which tool and what it was given.
// `id` names the answers that come without a message id, which Codex's to a slash command do.
export type Turn = {
  id: string;
  open: Map<string, TimelineItem>;
  message: string | null;
  parts: Map<string, number>;
  steps: Map<string, { tool: string; input: unknown }>;
};
export const newTurn = (): Turn => ({
  id: randomUUID(),
  open: new Map(),
  message: null,
  parts: new Map(),
  steps: new Map(),
});

export type Change =
  | { title: string }
  | { item: TimelineItem; first?: boolean; done?: boolean; delta?: { at: number; text: string } };

type Update = Record<string, unknown>;
const str = (value: unknown) => (typeof value === 'string' ? value : undefined);

// Tool updates are patches: a missing field keeps its value, and `content` replaces.
function patchTool(tool: Tool, update: Update) {
  const title = str(update.title);
  if (title) tool.title = cap(title);
  const kind = str(update.kind);
  if (kind) tool.tool = kind;
  const status = str(update.status);
  if (status && STATUSES.has(status)) tool.status = status as Tool['status'];
  const input = update.rawInput;
  if (input && typeof input === 'object' && Object.keys(input).length)
    tool.input = cap(JSON.stringify(input, null, 2));
  if (Array.isArray(update.content)) {
    const diffs: NonNullable<Tool['diffs']> = [];
    const texts: string[] = [];
    for (const part of update.content as Update[]) {
      if (part.type === 'diff' && str(part.path) !== undefined) {
        diffs.push({
          path: part.path as string,
          oldText: str(part.oldText) === undefined ? null : cap(part.oldText as string),
          newText: cap(str(part.newText) ?? ''),
        });
      } else if (part.type === 'content') {
        const text = str((part.content as Update | undefined)?.text);
        if (text) texts.push(text);
      }
    }
    if (diffs.length) tool.diffs = diffs;
    if (texts.length) tool.text = cap(texts.join('\n'));
  }
  const output = str(update.rawOutput);
  if (output !== undefined) {
    tool.output = cap(output);
    delete tool.text;
  }
  // Codex sends what a command prints piece by piece.
  const printed = str(
    ((update._meta as Update | undefined)?.terminal_output_delta as Update | undefined)?.data,
  );
  if (printed) tool.output = cap((tool.output ?? '') + printed);
}

function closeMessage(turn: Turn): Change[] {
  const item = turn.message === null ? undefined : turn.open.get(turn.message);
  if (!item || turn.message === null) return [];
  turn.open.delete(turn.message);
  turn.message = null;
  return [{ item, done: true }];
}

// Kinds not listed here are dropped, so nothing new reaches the timeline unreviewed.
export function translate(turn: Turn, update: Update): Change[] {
  switch (update.sessionUpdate) {
    case 'session_info_update': {
      const title = str(update.title);
      return title ? [{ title: title.slice(0, 200) }] : [];
    }
    case 'agent_message_chunk': {
      const content = update.content as Update | undefined;
      const text = content?.type === 'text' ? str(content.text) : undefined;
      if (!text) return [];
      const source = str(update.messageId) ?? `message-${turn.id}`;
      const part = turn.parts.get(source) ?? 0;
      // The adapter keeps one message id for text before and after a tool call. Each stretch is its own item.
      const partId = (n: number) => (n > 1 ? `${source}#${n}` : source);
      const existing = turn.message === partId(part) ? turn.open.get(turn.message) : undefined;
      if (existing?.kind === 'assistant') {
        const at = existing.text.length;
        if (at >= CAP) return [];
        existing.text += text;
        return [{ item: existing, delta: { at, text } }];
      }
      // A message has no end marker. The next message or tool ends it.
      const closed = closeMessage(turn);
      const id = partId(part + 1);
      turn.parts.set(source, part + 1);
      const item: TimelineItem = { id, kind: 'assistant', text };
      turn.open.set(id, item);
      turn.message = id;
      return [...closed, { item, first: true }];
    }
    case 'tool_call':
    case 'tool_call_update': {
      const id = str(update.toolCallId);
      if (!id) return [];
      const existing = turn.open.get(id);
      if (!existing && update.sessionUpdate === 'tool_call_update') return [];
      const closed = existing ? [] : closeMessage(turn);
      const tool: Tool =
        existing?.kind === 'tool'
          ? existing
          : { id, kind: 'tool', title: 'Tool', tool: 'other', status: 'pending' };
      const before = JSON.stringify(tool);
      patchTool(tool, update);
      const known = turn.steps.get(id);
      const step = browserTool(tool.title) ?? known?.tool;
      if (step) {
        const input = Object.keys(update.rawInput ?? {}).length ? update.rawInput : known?.input;
        turn.steps.set(id, { tool: step, input });
        tool.tool = 'browser';
        tool.title = cap(browserStep(step, input));
      }
      if (!existing) turn.open.set(id, tool);
      else if (JSON.stringify(tool) === before) return [];
      const done = tool.status === 'completed' || tool.status === 'failed';
      if (done) turn.open.delete(id);
      return [...closed, { item: tool, first: !existing, done }];
    }
    default:
      return [];
  }
}

// The adapter sends Claude's questions as form fields `question_<n>`, each with a free-text
// companion `question_<n>_custom`. A single question's text is the form's message.
export function readQuestions(form: { message?: unknown; requestedSchema?: { properties?: Update } }) {
  const questions: Question[] = [];
  for (const [key, value] of Object.entries(form.requestedSchema?.properties ?? {})) {
    if (!/^question_\d+$/.test(key) || !value || typeof value !== 'object') continue;
    const field = value as Update;
    const offered = field.oneOf ?? (field.items as Update | undefined)?.anyOf;
    questions.push({
      key,
      header: str(field.title),
      text: cap(str(field.description) ?? str(form.message) ?? ''),
      multi: field.type === 'array',
      options: (Array.isArray(offered) ? (offered as Update[]) : []).flatMap((option) => {
        const label = str(option.const);
        return label ? [{ label: cap(label), description: str(option.description) }] : [];
      }),
    });
  }
  return questions;
}

// The turn is over: whatever is still open is as complete as it gets.
export function finish(turn: Turn): Change[] {
  const changes = [...turn.open.values()].map((item) => {
    // Codex says nothing more about a command that Stop cut short.
    if (item.kind === 'tool' && item.status !== 'completed') item.status = 'failed';
    return { item, done: true };
  });
  turn.open.clear();
  turn.message = null;
  return changes;
}
