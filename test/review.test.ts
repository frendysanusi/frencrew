import { describe, expect, it } from 'vitest';
import { type Comment, places, reviewMessage, sameLine, shellWord, useReview } from '../src/web/review.ts';

describe('diff comments', () => {
  it('knows where each line of a hunk is in its file', () => {
    const hunk = {
      header: '@@ -10,3 +20,4 @@ function x() {',
      lines: [' same', '-gone', '+new one', '+new two', ' end', '\\ No newline at end of file'],
    };
    expect(places(hunk)).toEqual([
      { side: 'new', line: 20, code: 'same', near: '\n-gone' },
      { side: 'old', line: 11, code: 'gone', near: ' same\n+new one' },
      { side: 'new', line: 21, code: 'new one', near: '-gone\n+new two' },
      { side: 'new', line: 22, code: 'new two', near: '+new one\n end' },
      { side: 'new', line: 23, code: 'end', near: '+new two\n\\ No newline at end of file' },
      undefined,
    ]);
    expect(places({ header: '@@ -1 +0,0 @@', lines: ['-only'] })).toEqual([
      { side: 'old', line: 1, code: 'only', near: '\n' },
    ]);
  });

  it('writes the comments as one message, in file and line order', () => {
    const c = (path: string, side: 'old' | 'new', line: number, code: string, body: string): Comment => ({
      id: `${path}${line}`,
      near: '',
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
    // A removed line of a renamed file is numbered in the file under its earlier name.
    expect(reviewMessage([{ ...c('new.txt', 'old', 4, 'x', 'y'), from: 'old.txt' }])).toContain(
      'old.txt (now new.txt), removed line 4:',
    );
    expect(reviewMessage([{ ...c('new.txt', 'new', 4, 'x', 'y'), from: 'old.txt' }])).toContain(
      'new.txt, line 4:',
    );
  });

  it('keeps unsent comments per thread, and clears only the ones that were sent', () => {
    const { put, drop } = useReview.getState();
    const one = { id: '1', path: 'a', side: 'new' as const, line: 1, code: 'x', near: '', body: 'first' };
    put('t1', one);
    put('t1', { ...one, id: '2' });
    put('t1', { ...one, body: 'edited' });
    put('t2', { ...one, id: '3' });
    expect(useReview.getState().comments.t1?.map((c) => c.body)).toEqual(['edited', 'first']);
    drop('t1', '2');
    expect(useReview.getState().comments).toEqual({
      t1: [{ ...one, body: 'edited' }],
      t2: [{ ...one, id: '3' }],
    });
  });

  it('does not take a line for the one commented on because its number and text match', () => {
    const first = places({ header: '@@ -1,3 +1,3 @@', lines: [' if (a) {', '+  return null;', ' }'] })[1];
    const other = places({ header: '@@ -1,3 +1,3 @@', lines: [' if (b) {', '+  return null;', ' }'] })[1];
    if (!first || !other) throw new Error('no place');
    expect(sameLine({ ...first, path: 'a' }, { ...first, path: 'a' })).toBe(true);
    expect(sameLine({ ...first, path: 'a' }, { ...other, path: 'a' })).toBe(false);
  });

  it('sends once, keeps what was written meanwhile, and keeps why a send failed', async () => {
    useReview.setState({ comments: {}, sending: {}, failed: {} });
    const { put, send } = useReview.getState();
    const one = { id: '1', path: 'a', side: 'new' as const, line: 1, code: 'x', near: '', body: 'first' };
    put('t', one);
    put('t', { ...one, id: '2', body: 'second' });
    const posted: string[] = [];
    let finish = () => {};
    const post = (text: string) => {
      posted.push(text);
      return new Promise<void>((done) => {
        finish = done;
      });
    };
    const sending = send('t', post);
    expect(useReview.getState().sending.t).toBe(true);
    // Pressed again, as after closing and reopening the panel.
    await send('t', post);
    expect(posted).toHaveLength(1);
    // Changed and added while the first was on its way: neither was sent, both stay.
    put('t', { ...one, body: 'first, edited' });
    put('t', { ...one, id: '3', body: 'third' });
    finish();
    await sending;
    expect(useReview.getState().sending.t).toBe(false);
    expect(useReview.getState().comments.t?.map((c) => c.body)).toEqual(['first, edited', 'third']);

    await send('t', () => Promise.reject(new Error('That message is too long.')));
    expect(useReview.getState().failed.t).toBe('That message is too long.');
    expect(useReview.getState().comments.t).toHaveLength(2);
    await send('t', async () => {});
    expect(useReview.getState().failed.t).toBe('');
    expect(useReview.getState().comments.t).toEqual([]);
  });

  it('writes a branch name so that a shell takes it as it is', () => {
    expect(shellWord('feature/math-2.x')).toBe('feature/math-2.x');
    expect(shellWord('pay$HOME')).toBe("'pay$HOME'");
    expect(shellWord("it's;rm")).toBe(`'it'\\''s;rm'`);
  });
});
