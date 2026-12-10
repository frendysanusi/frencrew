import { create } from 'zustand';
import type { DiffFile } from '../shared/types.ts';

// A remark on one line of a diff, not yet sent. `side`: whether `line` counts in the file as it
// was ('old', for a removed line) or as it is now. `code` is the line's text, without its mark.
// `near` is the lines above and below it, which tell it from a line with the same number and text
// after the diff has changed. `from`: the file's earlier name, when it was renamed.
export type Comment = {
  id: string;
  path: string;
  side: 'old' | 'new';
  line: number;
  code: string;
  near: string;
  from?: string;
  body: string;
};

export type Place = Pick<Comment, 'side' | 'line' | 'code' | 'near'>;

// Where each line of a hunk is in its file. A "\ No newline" note is no line, and gets no place.
export function places(hunk: DiffFile['hunks'][number]): (Place | undefined)[] {
  const [, from = '1', to = '1'] = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header) ?? [];
  let old = Number(from);
  let now = Number(to);
  return hunk.lines.map((text, index) => {
    const code = text.slice(1);
    const near = `${hunk.lines[index - 1] ?? ''}\n${hunk.lines[index + 1] ?? ''}`;
    if (text[0] === '\\') return undefined;
    if (text[0] === '-') return { side: 'old', line: old++, code, near };
    if (text[0] === ' ') old++;
    return { side: 'new', line: now++, code, near };
  });
}

export const sameLine = (a: Place & { path: string }, b: Place & { path: string }) =>
  a.path === b.path && a.side === b.side && a.line === b.line && a.code === b.code && a.near === b.near;

// The comments as one message for the agent, in file and line order.
export function reviewMessage(comments: Comment[]) {
  const sorted = [...comments].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  // A removed line is numbered in the file as it was, which had another name if it was renamed.
  const parts = sorted.map(
    (c) =>
      `${c.side === 'old' && c.from ? `${c.from} (now ${c.path})` : c.path}, ${c.side === 'old' ? 'removed line' : 'line'} ${c.line}:\n> ${c.code.trim().slice(0, 200)}\n${c.body}`,
  );
  return `I have ${comments.length === 1 ? 'a comment' : 'comments'} on your changes:\n\n${parts.join('\n\n')}`;
}

// A name written so that a shell passes it on as it is, for a command that is shown to be copied.
export const shellWord = (name: string) =>
  /^[\w./-]+$/.test(name) ? name : `'${name.replaceAll("'", "'\\''")}'`;

// Unsent comments, per thread. They live as long as the page does, as does whether they are being
// sent and why that last failed, so closing the panel loses none of it.
export const useReview = create<{
  comments: Record<string, Comment[]>;
  sending: Record<string, boolean>;
  failed: Record<string, string>;
  put: (threadId: string, comment: Comment) => void;
  drop: (threadId: string, id: string) => void;
  send: (threadId: string, post: (text: string) => Promise<unknown>) => Promise<void>;
}>((set, get) => {
  const change = (threadId: string, how: (had: Comment[]) => Comment[]) =>
    set((state) => ({ comments: { ...state.comments, [threadId]: how(state.comments[threadId] ?? []) } }));
  return {
    comments: {},
    sending: {},
    failed: {},
    put: (threadId, comment) =>
      change(threadId, (had) =>
        had.some((c) => c.id === comment.id)
          ? had.map((c) => (c.id === comment.id ? comment : c))
          : [...had, comment],
      ),
    drop: (threadId, id) => change(threadId, (had) => had.filter((c) => c.id !== id)),
    async send(threadId, post) {
      const sent = get().comments[threadId] ?? [];
      if (get().sending[threadId] || sent.length === 0) return;
      set((state) => ({ sending: { ...state.sending, [threadId]: true } }));
      let failed = '';
      try {
        await post(reviewMessage(sent));
        // One changed while this was on its way is another comment now, and stays.
        change(threadId, (had) => had.filter((c) => !sent.includes(c)));
      } catch (e) {
        failed = (e as Error).message;
      }
      set((state) => ({
        sending: { ...state.sending, [threadId]: false },
        failed: { ...state.failed, [threadId]: failed },
      }));
    },
  };
});
