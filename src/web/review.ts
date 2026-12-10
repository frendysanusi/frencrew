import { create } from 'zustand';
import type { DiffFile } from '../shared/types.ts';

// A remark on one line of a diff, not yet sent. `side`: whether `line` counts in the file as it
// was ('old', for a removed line) or as it is now. `code` is the line's text, without its mark.
export type Comment = {
  id: string;
  path: string;
  side: 'old' | 'new';
  line: number;
  code: string;
  body: string;
};

export type Place = Pick<Comment, 'side' | 'line' | 'code'>;

// Where each line of a hunk is in its file. A "\ No newline" note is no line, and gets no place.
export function places(hunk: DiffFile['hunks'][number]): (Place | undefined)[] {
  const [, from = '1', to = '1'] = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header) ?? [];
  let old = Number(from);
  let now = Number(to);
  return hunk.lines.map((text) => {
    const code = text.slice(1);
    if (text[0] === '\\') return undefined;
    if (text[0] === '-') return { side: 'old', line: old++, code };
    if (text[0] === ' ') old++;
    return { side: 'new', line: now++, code };
  });
}

export const sameLine = (a: Place & { path: string }, b: Place & { path: string }) =>
  a.path === b.path && a.side === b.side && a.line === b.line && a.code === b.code;

// The comments as one message for the agent, in file and line order.
export function reviewMessage(comments: Comment[]) {
  const sorted = [...comments].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const parts = sorted.map(
    (c) =>
      `${c.path}, ${c.side === 'old' ? 'removed line' : 'line'} ${c.line}:\n> ${c.code.trim().slice(0, 200)}\n${c.body}`,
  );
  return `I have ${comments.length === 1 ? 'a comment' : 'comments'} on your changes:\n\n${parts.join('\n\n')}`;
}

// Unsent comments, per thread. They live as long as the page does.
export const useReview = create<{
  comments: Record<string, Comment[]>;
  put: (threadId: string, comment: Comment) => void;
  drop: (threadId: string, id: string) => void;
  clear: (threadId: string, ids: string[]) => void;
}>((set) => {
  const change = (threadId: string, how: (had: Comment[]) => Comment[]) =>
    set((state) => ({ comments: { ...state.comments, [threadId]: how(state.comments[threadId] ?? []) } }));
  return {
    comments: {},
    put: (threadId, comment) =>
      change(threadId, (had) =>
        had.some((c) => c.id === comment.id)
          ? had.map((c) => (c.id === comment.id ? comment : c))
          : [...had, comment],
      ),
    drop: (threadId, id) => change(threadId, (had) => had.filter((c) => c.id !== id)),
    clear: (threadId, ids) => change(threadId, (had) => had.filter((c) => !ids.includes(c.id))),
  };
});
