import type { Diff, DiffFile } from '../shared/types.ts';

// The most of a diff that is read, in bytes, and the most lines of it a page is given to show.
export const MAX_DIFF = 2_000_000;
export const MAX_LINES = 10_000;

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

// A name git wrote in quotes, starting at `at`: `\t`, `\"`, `\\` and bytes as `\303`. `end` is past its closing quote.
function quoted(line: string, at: number) {
  const bytes: number[] = [];
  let i = at + 1;
  for (; i < line.length && line[i] !== '"'; i++) {
    if (line[i] !== '\\') bytes.push(...Buffer.from(line[i] as string));
    else if (/[0-7]/.test(line[i + 1] ?? '')) {
      bytes.push(Number.parseInt(line.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      const next = line[++i] ?? '';
      bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    }
  }
  return { text: Buffer.from(bytes).toString(), end: i + 1 };
}

// The file a `diff --git a/<path> b/<path>` line is about. Without quotes the two cannot be told
// apart unless they are the same, which they are whenever no later line names the file.
function subject(pair: string) {
  if (!pair.includes('"')) {
    const middle = (pair.length - 1) / 2;
    const path = pair.slice(2, middle);
    return pair[middle] === ' ' && pair.slice(middle + 3) === path ? path : pair;
  }
  const end = pair[0] === '"' ? quoted(pair, 0).end : pair.indexOf(' "');
  return (pair[end + 1] === '"' ? quoted(pair, end + 1).text : pair.slice(end + 1)).slice(2);
}

// A name as the other lines give it. Git ends one that has a space in it with a tab.
const named = (given: string) => (given[0] === '"' ? quoted(given, 0).text : given.replace(/\t$/, ''));

// Reads `git diff` output into files and hunks. Lines keep their first character: space, + or -.
// `cut`: the output was already cut short.
export function parseDiff(raw: string, cut = false): Diff {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let lines = 0;
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = {
        path: subject(line.slice(11)),
        status: 'modified',
        binary: false,
        added: 0,
        removed: 0,
        hunks: [],
      };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const hunk = file.hunks.at(-1);
    if (line.startsWith('@@')) file.hunks.push({ header: line, lines: [] });
    else if (hunk) {
      // "\ No newline at end of file" is about the line above it, and is kept as it is.
      if (!/^[ +\\-]/.test(line)) continue;
      if (lines++ === MAX_LINES) return { files, truncated: true };
      hunk.lines.push(line);
      if (line[0] === '+') file.added++;
      if (line[0] === '-') file.removed++;
    } else if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      file.status = 'renamed';
      file.from = named(line.slice(12));
    } else if (line.startsWith('rename to ')) file.path = named(line.slice(10));
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true;
    else if (/^(--- "?a|\+\+\+ "?b)\//.test(line) && file.status !== 'renamed')
      file.path = named(line.slice(4)).slice(2);
  }
  return { files, truncated: cut };
}
