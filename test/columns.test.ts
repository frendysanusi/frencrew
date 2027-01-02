import { describe, expect, it } from 'vitest';
import type { Thread } from '../src/shared/types.ts';
import { boardColumns } from '../src/web/columns.ts';

const thread = (id: string, over: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  harness: 'claude',
  model: 'haiku',
  effort: null,
  status: 'done',
  approvals: 'ask',
  files: 'read_write',
  network: 'open',
  browser: 'local',
  projectId: null,
  branch: null,
  automationId: null,
  report: null,
  archived: false,
  unread: false,
  waiting: false,
  terminal: false,
  activity: null,
  updatedAt: 1,
  ...over,
});

// Each column as its name and the ids in it.
const board = (threads: Thread[], filter = 'all') =>
  boardColumns(threads, filter).map((column) => [column.label, column.threads.map((t) => t.id)]);

describe('the board', () => {
  it('has a column per status, in order, each in the order the conversations came', () => {
    const threads = [
      thread('a', { status: 'done' }),
      thread('b', { status: 'working' }),
      thread('c', { status: 'needs_you' }),
      thread('d', { status: 'failed' }),
      thread('e', { status: 'done' }),
    ];
    expect(board(threads)).toEqual([
      ['Needs you', ['c']],
      ['Working', ['b']],
      ['Done', ['a', 'e']],
      ['Failed', ['d']],
    ]);
  });

  it('leaves Failed out when nothing failed, and keeps the others when they are empty', () => {
    expect(board([])).toEqual([
      ['Needs you', []],
      ['Working', []],
      ['Done', []],
    ]);
  });

  it('shows one project, or the conversations of none', () => {
    const threads = [
      thread('a', { projectId: 'p1' }),
      thread('b', { projectId: 'p2', status: 'working' }),
      thread('c'),
      thread('d', { projectId: 'p1', status: 'failed' }),
    ];
    expect(board(threads, 'p1')).toEqual([
      ['Needs you', []],
      ['Working', []],
      ['Done', ['a']],
      ['Failed', ['d']],
    ]);
    // The failed one is in another project, so there is no Failed column here.
    expect(board(threads, 'assistant')).toEqual([
      ['Needs you', []],
      ['Working', []],
      ['Done', ['c']],
    ]);
  });
});
