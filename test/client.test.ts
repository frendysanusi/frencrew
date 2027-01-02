import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Thread, TimelineItem } from '../src/shared/types.ts';
import { openRequests, useStore } from '../src/web/client.ts';
import { news } from '../src/web/notify.ts';

const thread = (id: string): Thread => ({
  id,
  title: id,
  harness: 'claude',
  model: 'haiku',
  effort: null,
  status: 'done',
  approvals: 'ask',
  files: 'read_write',
  network: 'open',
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
});

// Answers each request when the test says so, to put a WebSocket message in between.
function slowFetch() {
  const waiting: ((res: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => waiting.push(resolve)));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    count: () => waiting.length,
    async answer(status: number, body: unknown) {
      waiting.shift()?.(new Response(JSON.stringify(body), { status }));
      await flush();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState({ threads: [], timelines: {} });
});

describe('store', () => {
  it('does not bring a deleted thread back from an older snapshot', async () => {
    const http = slowFetch();
    const loading = useStore.getState().loadThread('a');
    useStore.getState().receive({ type: 'thread_deleted', threadId: 'a' });
    await http.answer(200, { thread: thread('a'), items: [] });
    await http.answer(404, { error: 'No such thread.' });
    await loading;
    expect(useStore.getState().timelines.a).toBeNull();
    expect(useStore.getState().threads).toEqual([]);
  });

  it('moves a queued message below the answer once it is sent', () => {
    useStore.setState({
      timelines: {
        a: [
          { id: 'u1', kind: 'user', text: 'first' },
          { id: 'u2', kind: 'user', text: 'second', state: 'queued' },
          { id: 'm1', kind: 'assistant', text: 'answer' },
        ],
      },
    });
    useStore
      .getState()
      .receive({ type: 'item', threadId: 'a', item: { id: 'u2', kind: 'user', text: 'second' } });
    expect(useStore.getState().timelines.a?.map((i) => i.id)).toEqual(['u1', 'm1', 'u2']);
  });

  it('does not lose a thread created while the list was loading', async () => {
    const http = slowFetch();
    const loading = useStore.getState().loadThreads();
    useStore.getState().receive({ type: 'thread', thread: thread('new') });
    await http.answer(200, []);
    await http.answer(200, [thread('new')]);
    await loading;
    expect(useStore.getState().threads.map((t) => t.id)).toEqual(['new']);
  });

  it('finds the requests that still wait for an answer', () => {
    const asked: TimelineItem = {
      id: 'r2',
      kind: 'request',
      toolId: 't1',
      title: 'rm -rf build',
      options: [],
    };
    const items: TimelineItem[] = [
      { id: 'u1', kind: 'user', text: 'clean up' },
      { id: 'r1', kind: 'request', title: 'rm -rf dist', options: [], answer: 'Allowed' },
      asked,
      { id: 'r3', kind: 'request', title: 'Which one?', questions: [] },
    ];
    expect(openRequests(items).map((r) => r.id)).toEqual(['r2', 'r3']);
    // Answered elsewhere: the answer arrives as the same item, and the request is closed.
    useStore.setState({ timelines: { a: items } });
    useStore.getState().receive({ type: 'item', threadId: 'a', item: { ...asked, answer: 'Denied' } });
    expect(openRequests(useStore.getState().timelines.a ?? []).map((r) => r.id)).toEqual(['r3']);
  });

  it('does not bring an answered request back when two pages read the thread at once', async () => {
    const http = slowFetch();
    const asked: TimelineItem = { id: 'r1', kind: 'request', title: 'rm -rf dist', options: [] };
    const snapshot = { thread: { ...thread('a'), status: 'needs_you' }, items: [asked] };
    // Home reads it for the request, and the conversation's own page reads it when it is opened.
    const reads = [useStore.getState().loadThread('a'), useStore.getState().loadThread('a')];
    await http.answer(200, snapshot);
    useStore.getState().receive({ type: 'item', threadId: 'a', item: { ...asked, answer: 'Allowed' } });
    await http.answer(200, snapshot);
    await Promise.all(reads);
    expect(openRequests(useStore.getState().timelines.a ?? [])).toEqual([]);
  });

  it('has news when a conversation needs the user or its work ended, and not otherwise', () => {
    const was = (status: Thread['status'], more: Partial<Thread> = {}) => ({
      ...thread('a'),
      status,
      ...more,
    });
    expect(news(was('working'), was('needs_you'))).toEqual({ title: 'a', body: 'Needs your answer.' });
    expect(news(was('working'), was('done'))).toEqual({ title: 'a', body: 'Finished.' });
    expect(news(was('working'), was('done', { report: 'Two links are broken.' }))?.body).toBe(
      'Two links are broken.',
    );
    expect(news(was('working'), was('failed'))?.body).toBe('Failed.');
    // A run that found nothing put itself away.
    expect(news(was('working'), was('done', { archived: true }))).toBeNull();
    // Read, renamed or archived: the status is the same.
    expect(news(was('done'), was('done', { unread: false }))).toBeNull();
    expect(news(was('done'), was('working'))).toBeNull();
    expect(news(was('needs_you'), was('working'))).toBeNull();
    // Seen for the first time, as when the page loads.
    expect(news(undefined, was('done'))).toBeNull();
  });
});
