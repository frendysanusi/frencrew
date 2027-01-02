import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createShared, fileOf, titleOf, transcript } from '../src/server/shared.ts';
import type { Thread, TimelineItem } from '../src/shared/types.ts';

const ID = '1a2b3c4d-0000-4000-8000-000000000000';
const thread = (values: Partial<Thread> = {}): Thread => ({
  id: ID,
  title: 'Fix the login loop',
  harness: 'claude',
  model: 'opus',
  effort: null,
  status: 'done',
  approvals: 'auto',
  files: 'read_write',
  network: 'open',
  browser: 'local',
  projectId: 'p1',
  branch: 'main',
  automationId: null,
  report: null,
  archived: false,
  unread: false,
  waiting: false,
  terminal: false,
  activity: null,
  updatedAt: Date.UTC(2027, 0, 1, 10),
  ...values,
});
const temp = () => mkdtempSync(join(tmpdir(), 'frencrew-shared-'));
const mode = (path: string) => statSync(path).mode & 0o777;

describe('transcript', () => {
  it('writes what was said in full and each thing the agent did as one line', () => {
    const items: TimelineItem[] = [
      { id: 'u1', kind: 'user', text: 'Fix the redirect.\nIt loops.', files: ['log.txt', 'shot.png'] },
      { id: 'a1', kind: 'assistant', text: 'Let me look.' },
      {
        id: 't1',
        kind: 'tool',
        title: 'Edit src/auth.ts',
        tool: 'edit',
        status: 'completed',
        input: '{"file_path":"/workspace/src/auth.ts"}',
        output: 'SECRET OUTPUT',
        diffs: [{ path: '/workspace/src/auth.ts', oldText: 'SECRET OLD', newText: 'SECRET NEW' }],
      },
      { id: 't2', kind: 'tool', title: 'pnpm\ntest', tool: 'execute', status: 'failed', text: 'SECRET TEXT' },
      { id: 'r1', kind: 'request', title: 'rm -rf dist', options: [], answer: 'Denied' },
      {
        id: 'r2',
        kind: 'request',
        title: 'Please answer the following questions.',
        questions: [
          { key: 'question_0', text: 'Which color?', multi: false, options: [] },
          { key: 'question_1', text: 'Which drinks?', multi: true, options: [] },
        ],
      },
      { id: 'a2', kind: 'assistant', text: 'It was the session check.\n\n- one\n- two' },
      { id: 'n1', kind: 'notice', text: 'Stopped.' },
      { id: 'u2', kind: 'user', text: 'not sent yet', state: 'queued' },
      { id: 'u3', kind: 'user', text: 'never sent', state: 'dropped' },
      { id: 'u4', kind: 'user', text: 'Thanks.' },
      { id: 'u5', kind: 'user', text: 'One more thing.' },
    ];
    expect(transcript(thread(), items)).toBe(
      [
        '# Fix the login loop',
        '',
        '- Status: done',
        '- Agent: Claude, opus',
        '- Branch: main',
        '- Last change: 2027-01-01T10:00:00.000Z',
        '',
        '## You',
        '',
        'Fix the redirect.\nIt loops.',
        '',
        'Attached: log.txt, shot.png',
        '',
        '## Claude',
        '',
        'Let me look.',
        '',
        '- Edit src/auth.ts',
        '- pnpm test (failed)',
        '- Asked: rm -rf dist (answer: Denied)',
        '- Asked: Which color? Which drinks? (no answer yet)',
        '',
        'It was the session check.\n\n- one\n- two',
        '',
        '> Stopped.',
        '',
        '## You',
        '',
        'Thanks.',
        '',
        '## You',
        '',
        'One more thing.',
        '',
      ].join('\n'),
    );
  });

  it('names Codex, and leaves out a branch there is not', () => {
    const text = transcript(
      thread({ harness: 'codex', model: 'gpt-6-luna', branch: null, status: 'needs_you', title: 'A\nB' }),
      [{ id: 't1', kind: 'tool', title: 'ls', tool: 'execute', status: 'in_progress' }],
    );
    expect(text).toContain('# A B\n');
    expect(text).toContain('- Status: waiting for the user\n- Agent: Codex, gpt-6-luna\n- Last change');
    expect(text).toContain('## Codex\n\n- ls\n');
  });

  it('keeps the end of a very long conversation, and says the beginning was cut', () => {
    const items: TimelineItem[] = Array.from({ length: 50 }, (_, n) => ({
      id: `a${n}`,
      kind: 'assistant',
      text: `answer ${n} ${'x'.repeat(10_000)}\nlast line of ${n}`,
    }));
    const text = transcript(thread(), items);
    expect(text.length).toBeLessThan(301_000);
    expect(text.startsWith('# Fix the login loop\n')).toBe(true);
    expect(text).toContain('\n\n> The beginning of this conversation was cut. This is its end.\n\n');
    expect(text).not.toContain('answer 0 ');
    expect(text.endsWith('last line of 49\n')).toBe(true);
    // What is left starts at a whole line.
    expect(text.split('was cut. This is its end.\n\n')[1]).toMatch(/^(answer|last line of) \d+/);
    // A short one is left whole.
    expect(transcript(thread(), items.slice(0, 2))).not.toContain('was cut');
  });
});

describe('the shared folder', () => {
  it('names a file by the title in plain letters and the start of the id, whatever the title', () => {
    expect(fileOf(thread())).toBe('fix-the-login-loop-1a2b3c4d.md');
    const hostile = [
      '../../etc/passwd',
      '.hidden',
      '/',
      '..',
      '',
      '  ',
      'a/b\\c',
      'x\0y',
      '-rf',
      'É'.repeat(90),
    ];
    for (const title of hostile) {
      expect(fileOf(thread({ title }))).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*-1a2b3c4d\.md$/);
      expect(fileOf(thread({ title })).length).toBeLessThanOrEqual(52);
    }
    expect(fileOf(thread({ title: '../../etc/passwd' }))).toBe('etc-passwd-1a2b3c4d.md');
    expect(fileOf(thread({ title: '.hidden' }))).toBe('hidden-1a2b3c4d.md');
    expect(fileOf(thread({ title: '..' }))).toBe('conversation-1a2b3c4d.md');
    // An id that is not one gives nothing a path could act on either.
    expect(fileOf({ id: '../../x', title: 'a' })).toBe('a-.md');
    expect(titleOf(`say "hi"\nand ${'long '.repeat(40)}`)).toBe(`say hi and ${'long '.repeat(14).trim()}…`);
  });

  it("writes a project's conversations into its own folder, which a sandbox can read", () => {
    const root = join(temp(), 'shared');
    const shared = createShared(root);
    shared.write('p1', thread({ title: '../../escape' }), [{ id: 'u1', kind: 'user', text: 'hi' }]);
    shared.write('p2', thread({ title: 'Other project' }), []);
    expect(readdirSync(join(root, '..'))).toEqual(['shared']);
    expect(readdirSync(root).sort()).toEqual(['p1', 'p2']);
    expect(readdirSync(join(root, 'p1'))).toEqual(['escape-1a2b3c4d.md']);
    expect(readFileSync(join(root, 'p1', 'escape-1a2b3c4d.md'), 'utf8')).toContain('## You\n\nhi\n');
    // Only the user can enter the folder above. The sandbox is another user and gets one project's.
    expect(mode(root)).toBe(0o700);
    expect(mode(join(root, 'p1'))).toBe(0o755);
    expect(mode(join(root, 'p1', 'escape-1a2b3c4d.md'))).toBe(0o644);
    expect(shared.folder('p1')).toBe(join(root, 'p1'));
    for (const id of ['..', '../p2', 'a/b', '', '.']) expect(() => shared.folder(id)).toThrow();
    for (const id of ['..', '']) expect(() => shared.forget(id)).toThrow();
    expect(readdirSync(root).sort()).toEqual(['p1', 'p2']);
  });

  it('leaves one file when a conversation gets another title', () => {
    const root = temp();
    const shared = createShared(root);
    const other = thread({ id: 'ffffffff-0000-4000-8000-000000000000', title: 'Other' });
    shared.write('p1', thread({ title: 'First title' }), []);
    shared.write('p1', other, []);
    shared.write('p1', thread({ title: 'Second title' }), []);
    expect(readdirSync(join(root, 'p1')).sort()).toEqual(['other-ffffffff.md', 'second-title-1a2b3c4d.md']);
  });

  it('lists the conversations newest first, and drops what is deleted', () => {
    const root = temp();
    const shared = createShared(root);
    const old = thread({ title: 'Old "one"', updatedAt: Date.UTC(2026, 11, 31) });
    const recent = thread({ id: 'ffffffff-0000-4000-8000-000000000000', title: 'New', status: 'working' });
    for (const t of [old, recent]) shared.write('p1', t, []);
    shared.index('p1', [old, recent]);
    const index = () => readFileSync(join(root, 'p1', 'INDEX.md'), 'utf8');
    expect(index().split('\n').slice(-3)).toEqual([
      '- new-ffffffff.md: "New", working, last change 2027-01-01T10:00:00.000Z',
      '- old-one-1a2b3c4d.md: "Old one", done, last change 2026-12-31T00:00:00.000Z',
      '',
    ]);

    shared.drop('p1', old.id);
    shared.index('p1', [recent]);
    expect(readdirSync(join(root, 'p1')).sort()).toEqual(['INDEX.md', 'new-ffffffff.md']);
    expect(index()).not.toContain('old-one');
    // Nothing there to drop is no error.
    shared.drop('p9', old.id);
    shared.forget('p9');

    shared.forget('p1');
    expect(readdirSync(root)).toEqual([]);
    shared.clear();
    expect(() => readdirSync(root)).toThrow();
  });
});
