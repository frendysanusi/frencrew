import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../src/shared/types.ts';
import { useStore } from '../src/web/client.ts';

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
});
