import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../src/shared/types.ts';
import { useStore } from '../src/web/client.ts';

const thread = (id: string): Thread => ({
  id,
  title: id,
  model: 'haiku',
  effort: null,
  status: 'done',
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
