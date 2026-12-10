import { describe, expect, it } from 'vitest';
import { MAX_LINES, parseDiff } from '../src/server/diff.ts';

const RAW = `diff --git a/math.js b/math.js
index 1111111..2222222 100644
--- a/math.js
+++ b/math.js
@@ -1,2 +1,3 @@
 export const add = (a, b) => a + b;
-export const old = 1;
+export const sub = (a, b) => a - b;
+export const mul = (a, b) => a * b;
\\ No newline at end of file
diff --git a/my notes.txt b/my notes.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/my notes.txt\t
@@ -0,0 +1 @@
+hello
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 4444444..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old name.txt b/new name.txt
similarity index 90%
rename from old name.txt
rename to new name.txt
index 5555555..6666666 100644
--- a/old name.txt\t
+++ b/new name.txt\t
@@ -1,2 +1,2 @@
 same
-before
+after
diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..7777777
Binary files /dev/null and b/logo.png differ
diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;

describe('parseDiff', () => {
  it('reads files, what happened to each, and their lines', () => {
    const { files, truncated } = parseDiff(RAW);
    expect(truncated).toBe(false);
    expect(files.map(({ hunks: _hunks, ...file }) => file)).toEqual([
      { path: 'math.js', status: 'modified', binary: false, added: 2, removed: 1 },
      { path: 'my notes.txt', status: 'added', binary: false, added: 1, removed: 0 },
      { path: 'gone.txt', status: 'deleted', binary: false, added: 0, removed: 1 },
      { path: 'new name.txt', from: 'old name.txt', status: 'renamed', binary: false, added: 1, removed: 1 },
      { path: 'logo.png', status: 'added', binary: true, added: 0, removed: 0 },
      { path: 'run.sh', status: 'modified', binary: false, added: 0, removed: 0 },
    ]);
    expect(files[0]?.hunks).toEqual([
      {
        header: '@@ -1,2 +1,3 @@',
        lines: [
          ' export const add = (a, b) => a + b;',
          '-export const old = 1;',
          '+export const sub = (a, b) => a - b;',
          '+export const mul = (a, b) => a * b;',
          '\\ No newline at end of file',
        ],
      },
    ]);
  });

  it('reads file names that git writes in quotes', () => {
    const raw = [
      'diff --git "a/we\\tird \\"name\\".txt" "b/we\\tird \\"name\\".txt"',
      'new file mode 100644',
      '--- /dev/null',
      '+++ "b/we\\tird \\"name\\".txt"',
      '@@ -0,0 +1 @@',
      '+x',
      'diff --git "a/back\\\\slash" "b/caf\\303\\251\\n"',
      'similarity index 100%',
      'rename from "back\\\\slash"',
      'rename to "caf\\303\\251\\n"',
      'diff --git "a/only\\tmode" "b/only\\tmode"',
      'old mode 100644',
      'new mode 100755',
    ].join('\n');
    expect(parseDiff(raw).files.map((f) => [f.from, f.path])).toEqual([
      [undefined, 'we\tird "name".txt'],
      ['back\\slash', 'café\n'],
      [undefined, 'only\tmode'],
    ]);
  });

  it('stops at a number of lines a page can show, and says so', () => {
    const file = (name: string) =>
      `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1 @@\n${'+x\n'.repeat(MAX_LINES - 10)}`;
    const { files, truncated } = parseDiff(file('one') + file('two') + file('three'));
    expect(truncated).toBe(true);
    expect(files.map((f) => [f.path, f.hunks[0]?.lines.length ?? 0])).toEqual([
      ['one', MAX_LINES - 10],
      ['two', 10],
    ]);
    expect(parseDiff(file('one')).truncated).toBe(false);
    // The helper cut it off, which only it can know: the cut is counted in bytes.
    expect(parseDiff(file('one'), true).truncated).toBe(true);
  });

  it('reads nothing from no changes', () => {
    expect(parseDiff('')).toEqual({ files: [], truncated: false });
  });
});
