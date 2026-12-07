import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { connectAcp } from '../src/server/acp.ts';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import type { Sandboxes } from '../src/server/sandbox.ts';
import { createApp, startServer } from '../src/server/server.ts';
import { createThreads } from '../src/server/threads.ts';
import { finish, newTurn, translate } from '../src/server/translate.ts';
import type { ServerMessage, ThreadDetail, TimelineItem } from '../src/shared/types.ts';

// A real turn recorded from claude-agent-acp, with a made-up account in its auth message.
const RECORDED = readFileSync(new URL('./fixtures/acp/write-and-run.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter(Boolean);
const parsed = RECORDED.flatMap((line) => {
  try {
    return [
      JSON.parse(line) as { id?: number; method?: string; result?: object; params: { update: object } },
    ];
  } catch {
    return [];
  }
});
const answer = (id: number) => parsed.find((m) => m.id === id && !m.method)?.result ?? {};
const DURING_PROMPT = RECORDED.slice(
  RECORDED.findIndex((line) => line.includes('session_info_update')),
  -1,
);

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';

// Stands in for Docker and the adapter: answers calls by method and replays the recorded turn.
function fakeSandboxes(opts: { resumeFails?: boolean } = {}) {
  const containers = new Set<string>();
  const volumes = new Set<string>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const replies: unknown[] = [];
  const log: string[] = [];
  const sb = {
    syncLogin: async (home: string) => {
      log.push(`sync ${home}`);
      volumes.add(home);
      return false;
    },
    create: async (name: string, v: { home: string; workspace?: string }) => {
      if (containers.has(name)) throw new Error('name in use');
      containers.add(name);
      if (v.workspace) volumes.add(v.workspace);
    },
    start: async () => {},
    remove: async (name: string) => containers.delete(name),
    removeVolume: async (name: string) => {
      log.push(`remove ${name}`);
      volumes.delete(name);
    },
    removeThreadContainers: async () => containers.clear(),
    spawn: async () => {
      const stdin = new PassThrough();
      const output = new PassThrough();
      const say = (message: object) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      createInterface({ input: stdin }).on('line', async (line) => {
        const { id, method, params, result } = JSON.parse(line);
        if (!method) return replies.push(result);
        calls.push({ method, params });
        if (method === 'initialize') return say({ id, result: answer(1) });
        if (method === 'session/new') return say({ id, result: answer(2) });
        if (method === 'session/resume') {
          return say(
            opts.resumeFails
              ? { id, error: { code: -32002, message: 'person@example.com' } }
              : { id, result: {} },
          );
        }
        if (method !== 'session/prompt') return say({ id, result: {} });
        for (const recorded of DURING_PROMPT) {
          await new Promise((r) => setTimeout(r, 1));
          output.write(`${recorded}\n`);
        }
        say({ id, result: { stopReason: 'end_turn' } });
      });
      return { stdin, output, exited: new Promise<number>(() => {}) };
    },
  } as unknown as Sandboxes;
  return { sb, containers, volumes, calls, replies, log };
}

function setup(
  fake = fakeSandboxes(),
  db = openDb(mkdtempSync(join(tmpdir(), 'frencrew-threads-'))),
  signedIn = true,
) {
  const sent: ServerMessage[] = [];
  const threads = createThreads({
    db: db.db,
    sb: fake.sb,
    prefix: 'test',
    broadcast: (message) => sent.push(structuredClone(message)),
    claudeSignedIn: async () => signedIn,
  });
  threads.start();
  const app = createApp(TOKEN, null, undefined, threads);
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`http://${HOST}/api/threads${path}`, {
      method,
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const detail = async (id: string) => (await (await call('GET', `/${id}`)).json()) as ThreadDetail;
  async function settled(id: string) {
    for (let i = 0; i < 200; i++) {
      const found = await detail(id);
      if (found.thread.status !== 'working') return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('the turn never finished');
  }
  async function create(text = 'Write hi to a file') {
    const res = await call('POST', '', { text, model: 'haiku', effort: 'high' });
    return { res, id: res.status === 201 ? ((await res.json()) as { id: string }).id : '' };
  }
  return { ...fake, db, sent, call, detail, settled, create };
}

describe('translate', () => {
  it('turns the recorded turn into two tool cards and one answer', () => {
    const turn = newTurn();
    const items = new Map<string, TimelineItem>();
    const titles: string[] = [];
    const updates = parsed.filter((m) => m.method === 'session/update').map((m) => m.params.update);
    for (const change of [
      ...updates.flatMap((u) => translate(turn, u as Record<string, unknown>)),
      ...finish(turn),
    ]) {
      if ('title' in change) titles.push(change.title);
      else items.set(change.item.id, change.item);
    }
    expect(titles).toEqual(['Writing hi to a.txt']);
    expect([...items.values()]).toEqual([
      {
        id: 'toolu_01CcBxn6n3NpP9ArpUX4vLqB',
        kind: 'tool',
        title: 'Write a.txt',
        tool: 'edit',
        status: 'completed',
        input: JSON.stringify({ file_path: '/workspace/a.txt', content: 'hi\n' }, null, 2),
        // The diff arrived before the update that completed the tool, and is kept.
        diffs: [{ path: '/workspace/a.txt', oldText: null, newText: 'hi\n' }],
        output: expect.stringContaining('File created successfully'),
      },
      {
        id: 'toolu_013Nw6vqGRUTpZVdHM3PA8Qf',
        kind: 'tool',
        title: 'cat a.txt',
        tool: 'execute',
        status: 'completed',
        input: JSON.stringify({ command: 'cat a.txt', description: 'Print contents of a.txt' }, null, 2),
        output: 'hi',
      },
      {
        id: 'msg_011ChnVzr9Z1GNC7zZsxVqaX',
        kind: 'assistant',
        text: '**`/workspace/a.txt` now contains `hi`, and `cat` confirmed it.**',
      },
    ]);
  });

  it('ends a message when a tool starts, and drops kinds it does not know', () => {
    const turn = newTurn();
    const chunk = {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: 'Let me look.' },
    };
    expect(translate(turn, chunk)).toEqual([
      { item: { id: 'm1', kind: 'assistant', text: 'Let me look.' }, first: true },
    ]);
    expect(translate(turn, { ...chunk, content: { type: 'text', text: ' Now.' } })[0]).toMatchObject({
      delta: { at: 12, text: ' Now.' },
    });
    const [closed, tool] = translate(turn, {
      sessionUpdate: 'tool_call',
      toolCallId: 't1',
      title: 'Read x',
      kind: 'read',
    });
    expect(closed).toMatchObject({ item: { id: 'm1' }, done: true });
    expect(tool).toMatchObject({ item: { id: 't1', status: 'pending' }, first: true, done: false });
    // The same message id continues after the tool, as a new item that leaves the first intact.
    const [after] = translate(turn, { ...chunk, content: { type: 'text', text: 'Found it.' } });
    expect(after).toEqual({ item: { id: 'm1#2', kind: 'assistant', text: 'Found it.' }, first: true });
    expect(closed).toMatchObject({ item: { id: 'm1', text: 'Let me look. Now.' } });
    expect(translate(turn, { sessionUpdate: 'usage_update', used: 1 })).toEqual([]);
    expect(
      translate(turn, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hm' } }),
    ).toEqual([]);
  });
});

describe('acp', () => {
  it('fails a call made after the agent process has gone, instead of waiting forever', async () => {
    const io = { stdin: new PassThrough(), output: new PassThrough(), exited: Promise.resolve(1) };
    const acp = connectAcp(io, { onUpdate: () => {}, onPermission: () => null });
    await acp.closed;
    await expect(acp.call('session/prompt', {})).rejects.toThrow('stopped');
  });
});

describe('threads API', () => {
  it('streams a turn, saves it in order, and keeps the account out of it', async () => {
    const t = setup();
    const { res, id } = await t.create();
    expect(res.status).toBe(201);
    expect((await t.call('POST', `/${id}/messages`, { text: 'and again' })).status).toBe(409);
    const { thread, items } = await t.settled(id);

    expect(thread).toMatchObject({
      title: 'Writing hi to a.txt',
      model: 'haiku',
      effort: 'high',
      status: 'done',
    });
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'tool', 'assistant']);
    expect(items.at(-1)).toMatchObject({
      text: '**`/workspace/a.txt` now contains `hi`, and `cat` confirmed it.**',
    });
    // The permission request (id 0 in the recording) was answered with its allow option.
    expect(t.replies).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow-once' } }]);
    expect(t.calls.map((c) => c.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_mode',
      'session/set_config_option',
      'session/set_config_option',
      'session/prompt',
    ]);
    expect(t.calls[2]?.params.modeId).toBe('bypassPermissions');

    const live = t.sent.filter((m) => m.type === 'delta').map((m) => (m.type === 'delta' ? m.at : -1));
    expect(live).toEqual([3, 18, 37, 54]);
    const everything =
      JSON.stringify(t.sent) + JSON.stringify(t.db.sqlite.prepare('select * from events').all());
    expect(everything).not.toContain('person@example.com');
    expect(everything).not.toContain('Example Org');
    expect(everything).not.toContain('toolResponse');
  });

  it('continues the saved session after a restart', async () => {
    const first = setup();
    const { id } = await first.create();
    await first.settled(id);

    const second = setup(fakeSandboxes(), first.db);
    expect((await second.call('POST', `/${id}/messages`, { text: 'What did you write?' })).status).toBe(202);
    const { items } = await second.settled(id);
    expect(second.calls[1]).toMatchObject({
      method: 'session/resume',
      params: { sessionId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(second.calls.map((c) => c.method)).not.toContain('session/new');
    expect(items.filter((i) => i.kind === 'user')).toHaveLength(2);
  });

  it('starts a fresh session, and says so, when the old one cannot be resumed', async () => {
    const first = setup();
    const { id } = await first.create();
    await first.settled(id);

    const second = setup(fakeSandboxes({ resumeFails: true }), first.db);
    await second.call('POST', `/${id}/messages`, { text: 'Still there?' });
    const { thread, items } = await second.settled(id);
    expect(thread.status).toBe('done');
    expect(second.calls.map((c) => c.method)).toContain('session/new');
    expect(items.find((i) => i.kind === 'notice')).toMatchObject({
      text: expect.stringContaining("couldn't reopen"),
    });
    expect(JSON.stringify(items)).not.toContain('person@example.com');
  });

  it('deletes a thread mid-turn with its sandbox and volumes', async () => {
    const t = setup();
    const { id } = await t.create();
    await new Promise((r) => setTimeout(r, 10));
    expect((await t.call('DELETE', `/${id}`)).status).toBe(204);
    expect([...t.containers, ...t.volumes]).toEqual([]);
    expect((await t.call('GET', `/${id}`)).status).toBe(404);
    expect(t.db.sqlite.prepare('select count(*) as n from events').get()).toEqual({ n: 0 });
    expect(t.sent.at(-1)).toEqual({ type: 'thread_deleted', threadId: id });
    // A login renewed during the cut-short turn is handed back before the home goes.
    const home = `test-thread-${id}-home`;
    expect(t.log.filter((entry) => entry === `sync ${home}`)).toHaveLength(2);
    expect(t.log.slice(-3)).toEqual([`sync ${home}`, `remove ${home}`, `remove test-thread-${id}-work`]);
    await new Promise((r) => setTimeout(r, 60));
    expect(t.db.sqlite.prepare('select count(*) as n from events').get()).toEqual({ n: 0 });
  });

  it("reads the models and reasoning levels from Claude's own list", async () => {
    const t = setup();
    const options = await (await t.call('GET', '/options')).json();
    expect(options.models.map((m: { value: string }) => m.value)).toEqual(['default', 'sonnet', 'haiku']);
    expect(options.efforts.map((e: { value: string }) => e.value)).toEqual([
      'default',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect([...t.containers, ...t.volumes]).toEqual([]);
  });

  it('answers the first model request after a start, while the image is still being checked', async () => {
    const fake = fakeSandboxes();
    let state = 'missing';
    const ready = new Promise<string>((r) => setTimeout(() => r('img'), 30)).then((tag) => {
      state = 'ready';
      return tag;
    });
    Object.assign(fake.sb, {
      loginVolume: 'test-login',
      imageState: () => state,
      ensureImage: () => ready,
      exec: async () => ({ code: 0, output: '' }),
    });
    const home = mkdtempSync(join(tmpdir(), 'frencrew-start-'));
    const server = await startServer({ home, port: 0, prefix: 'test', webPort: null }, fake.sb);
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/threads/options`, {
        headers: { cookie: `${COOKIE}=${server.token}` },
      });
      expect(res.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it('refuses bad input, unknown threads and a signed-out Claude', async () => {
    const t = setup();
    expect((await t.call('POST', '', { text: ' ', model: 'haiku' })).status).toBe(400);
    expect((await t.call('POST', '', { text: 'hi', model: 'a b' })).status).toBe(400);
    expect((await t.call('GET', '/not-an-id')).status).toBe(404);
    expect((await t.call('DELETE', '/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect(await (await t.call('GET', '')).json()).toEqual([]);

    const signedOut = setup(fakeSandboxes(), undefined, false);
    const res = await signedOut.call('POST', '', { text: 'hi', model: 'haiku' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Sign in to Claude in Settings first.' });
    expect((await signedOut.call('GET', '/options')).status).toBe(409);
  });
});
