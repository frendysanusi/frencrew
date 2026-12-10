import { describe, expect, it } from 'vitest';
import { type Comment, places, reviewMessage, useReview } from '../src/web/review.ts';

describe('diff comments', () => {
  it('knows where each line of a hunk is in its file', () => {
    const hunk = {
      header: '@@ -10,3 +20,4 @@ function x() {',
      lines: [' same', '-gone', '+new one', '+new two', ' end', '\\ No newline at end of file'],
    };
    expect(places(hunk)).toEqual([
      { side: 'new', line: 20, code: 'same' },
      { side: 'old', line: 11, code: 'gone' },
      { side: 'new', line: 21, code: 'new one' },
      { side: 'new', line: 22, code: 'new two' },
      { side: 'new', line: 23, code: 'end' },
      undefined,
    ]);
    expect(places({ header: '@@ -1 +0,0 @@', lines: ['-only'] })).toEqual([
      { side: 'old', line: 1, code: 'only' },
    ]);
  });

  it('writes the comments as one message, in file and line order', () => {
    const c = (path: string, side: 'old' | 'new', line: number, code: string, body: string): Comment => ({
      id: `${path}${line}`,
      path,
      side,
      line,
      code,
      body,
    });
    expect(
      reviewMessage([
        c('b.js', 'new', 9, '  return a * b;', 'Use times().'),
        c('a.txt', 'old', 2, 'old notes', 'Why remove this?'),
        c('b.js', 'new', 3, 'x', 'First.'),
      ]),
    ).toBe(
      'I have comments on your changes:\n\n' +
        'a.txt, removed line 2:\n> old notes\nWhy remove this?\n\n' +
        'b.js, line 3:\n> x\nFirst.\n\n' +
        'b.js, line 9:\n> return a * b;\nUse times().',
    );
    expect(reviewMessage([c('a', 'new', 1, 'x', 'y')])).toMatch(/^I have a comment on your changes:/);
  });

  it('keeps unsent comments per thread, and clears only the ones that were sent', () => {
    const { put, drop, clear } = useReview.getState();
    const one = { id: '1', path: 'a', side: 'new' as const, line: 1, code: 'x', body: 'first' };
    put('t1', one);
    put('t1', { ...one, id: '2' });
    put('t1', { ...one, body: 'edited' });
    put('t2', { ...one, id: '3' });
    expect(useReview.getState().comments.t1?.map((c) => c.body)).toEqual(['edited', 'first']);
    // Written while the others were being sent.
    put('t1', { ...one, id: '4' });
    clear('t1', ['1', '2']);
    expect(useReview.getState().comments.t1?.map((c) => c.id)).toEqual(['4']);
    drop('t1', '4');
    expect(useReview.getState().comments).toEqual({ t1: [], t2: [{ ...one, id: '3' }] });
  });
});
