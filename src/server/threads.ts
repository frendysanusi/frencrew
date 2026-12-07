import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { desc, eq, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type {
  Choice,
  ServerMessage,
  Thread,
  ThreadDetail,
  ThreadOptions,
  TimelineItem,
} from '../shared/types.ts';
import { type Acp, AcpError, connectAcp, type PermissionRequest } from './acp.ts';
import type { Sandboxes } from './sandbox.ts';
import * as schema from './schema.ts';
import { type Change, finish, newTurn, type Turn, translate } from './translate.ts';

const { threads, events } = schema;
const ADAPTER = ['claude-agent-acp'];
const SESSION = { cwd: '/workspace', mcpServers: [] };
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const VALUE = /^[\w.[\]-]{1,64}$/;
const MAX_MESSAGE = 100_000;
const SIGN_IN = 'Sign in to Claude in Settings first.';

export class ThreadError extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = typeof threads.$inferSelect;
// `login`: which version of the shared login this sandbox last synced with.
type Live = { acp: Acp; sessionId: string; login: number };
type Deps = {
  db: BetterSQLite3Database<typeof schema>;
  sb: Sandboxes;
  prefix: string;
  broadcast: (message: ServerMessage) => void;
  claudeSignedIn: () => Promise<boolean>;
};

const toThread = (row: Row): Thread => ({
  id: row.id,
  title: row.title,
  model: row.model,
  effort: row.effort,
  status: row.status,
  updatedAt: row.updatedAt.getTime(),
});

// Until approvals arrive, a thread runs with full access inside its sandbox.
const allow = (request: PermissionRequest) =>
  request.options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always')?.optionId ?? null;

// The adapter's stderr is never kept: it is its own log, not ours.
const discard = () =>
  new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });

function choices(started: Record<string, unknown>, id: string): Choice[] {
  const options = (started.configOptions as { id: string; options?: Choice[] }[] | undefined)?.find(
    (o) => o.id === id,
  )?.options;
  return (options ?? []).map(({ value, name, description }) => ({ value, name, description }));
}

export function createThreads({ db, sb, prefix, broadcast, claudeSignedIn }: Deps) {
  const sessions = new Map<string, Live>();
  // Items of the running turn, per thread. They are saved when they complete.
  const turns = new Map<string, Turn>();
  // One thing at a time per thread: a start, a turn or a delete.
  const chains = new Map<string, Promise<void>>();
  const busy = new Set<string>();
  const deleted = new Set<string>();
  let stopped = false;
  // Nothing more may be written for a thread that is gone, or once the server is closing.
  const gone = (id: string) => stopped || deleted.has(id);
  // Goes up whenever a sandbox hands back a renewed login, so the others know to fetch it.
  let loginVersion = 0;
  let options: ThreadOptions | undefined;
  let probing: Promise<ThreadOptions> | undefined;

  const names = (id: string) => {
    const container = `${prefix}-thread-${id}`;
    return { container, home: `${container}-home`, work: `${container}-work` };
  };
  const find = (id: string) =>
    ID.test(id) ? db.select().from(threads).where(eq(threads.id, id)).get() : undefined;
  function need(id: string) {
    const row = find(id);
    if (!row) throw new ThreadError(404, 'No such thread.');
    return row;
  }

  function update(id: string, values: Partial<Row>) {
    const row = db
      .update(threads)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(threads.id, id))
      .returning()
      .get();
    if (row) broadcast({ type: 'thread', thread: toThread(row) });
  }

  function save(threadId: string, item: TimelineItem) {
    db.insert(events)
      .values({
        threadId,
        seq: sql`(select coalesce(max(seq), 0) + 1 from events where thread_id = ${threadId})`,
        itemId: item.id,
        kind: item.kind,
        data: item,
      })
      .run();
  }

  function add(threadId: string, item: TimelineItem) {
    save(threadId, item);
    broadcast({ type: 'item', threadId, item });
  }

  function apply(threadId: string, changes: Change[]) {
    if (gone(threadId)) return;
    for (const change of changes) {
      if ('title' in change) {
        update(threadId, { title: change.title });
        continue;
      }
      const { item, delta } = change;
      // Two rows per item: where it sits in the timeline, then what it ended as.
      if (change.first || change.done) save(threadId, item);
      broadcast(
        delta ? { type: 'delta', threadId, itemId: item.id, ...delta } : { type: 'item', threadId, item },
      );
    }
  }

  async function syncLogin(home: string) {
    if (await sb.syncLogin(home)) loginVersion++;
    return loginVersion;
  }

  function remember(started: Record<string, unknown>) {
    const models = choices(started, 'model');
    if (models.length) options = { models, efforts: choices(started, 'effort') };
  }

  async function connect(container: string, onUpdate: (update: Record<string, unknown>) => void) {
    const acp = connectAcp(await sb.spawn(container, ADAPTER, discard()), { onUpdate, onPermission: allow });
    await acp.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'frencrew', version: '0' },
    });
    return acp;
  }

  // Starts the thread's sandbox and opens its session, resuming the saved one if there is one.
  async function open(row: Row): Promise<Live> {
    const existing = sessions.get(row.id);
    if (existing) return existing;
    const { container, home, work } = names(row.id);
    const alive = () => {
      if (gone(row.id)) throw new Error('The thread was deleted.');
    };
    await sb.remove(container);
    const login = await syncLogin(home);
    alive();
    await sb.create(container, { home, workspace: work }, true);
    alive();
    await sb.start(container);
    alive();
    const acp = await connect(container, (update) => {
      const turn = turns.get(row.id);
      if (turn) apply(row.id, translate(turn, update));
    });
    acp.closed.then(() => {
      if (sessions.get(row.id)?.acp === acp) sessions.delete(row.id);
    });

    let sessionId = row.sessionId;
    let started: Record<string, unknown> = {};
    if (sessionId) {
      try {
        started = await acp.call('session/resume', { sessionId, ...SESSION });
      } catch (error) {
        if (!(error instanceof AcpError)) throw error;
        sessionId = null;
        add(row.id, {
          id: randomUUID(),
          kind: 'notice',
          text: "Claude couldn't reopen the earlier conversation, so it continues without its memory of it.",
        });
      }
    }
    if (!sessionId) {
      started = await acp.call('session/new', SESSION);
      sessionId = String(started.sessionId);
      alive();
      update(row.id, { sessionId });
    }
    remember(started);
    await acp.call('session/set_mode', { sessionId, modeId: 'bypassPermissions' });
    await acp.call('session/set_config_option', { sessionId, configId: 'model', value: row.model });
    if (row.effort) {
      await acp.call('session/set_config_option', { sessionId, configId: 'effort', value: row.effort });
    }
    alive();
    const live = { acp, sessionId, login };
    sessions.set(row.id, live);
    return live;
  }

  async function turn(id: string, text: string) {
    const current = newTurn();
    let failure: string | undefined;
    try {
      const row = find(id);
      if (!row || gone(id)) return;
      const live = await open(row);
      if (live.login !== loginVersion) live.login = await syncLogin(names(id).home);
      turns.set(id, current);
      await live.acp.call('session/prompt', { sessionId: live.sessionId, prompt: [{ type: 'text', text }] });
    } catch (error) {
      failure =
        error instanceof AcpError
          ? `Claude returned an error (code ${error.code}).`
          : `The sandbox stopped: ${(error as Error).message}`;
    } finally {
      turns.delete(id);
      busy.delete(id);
    }
    if (gone(id)) return;
    apply(id, finish(current));
    if (failure) add(id, { id: randomUUID(), kind: 'notice', text: failure, error: true });
    update(id, { status: failure ? 'failed' : 'done' });
    const live = sessions.get(id);
    if (live) live.login = await syncLogin(names(id).home).catch(() => live.login);
  }

  // Marks the thread busy before anything is awaited, so a second message can't slip in.
  function run(id: string, text: string) {
    busy.add(id);
    update(id, { status: 'working' });
    add(id, { id: randomUUID(), kind: 'user', text });
    const chain = (chains.get(id) ?? Promise.resolve()).then(() =>
      turn(id, text).catch((error) => console.error(`thread ${id}: ${(error as Error).message}`)),
    );
    chains.set(id, chain);
  }

  const message = (text: unknown) => {
    if (typeof text !== 'string' || !text.trim()) throw new ThreadError(400, 'Write a message first.');
    if (text.length > MAX_MESSAGE) throw new ThreadError(400, 'That message is too long.');
    return text;
  };

  async function create(input: { text?: unknown; model?: unknown; effort?: unknown }): Promise<Thread> {
    const text = message(input.text);
    const { model, effort } = input;
    if (typeof model !== 'string' || !VALUE.test(model)) throw new ThreadError(400, 'Pick a model.');
    if (effort != null && (typeof effort !== 'string' || !VALUE.test(effort))) {
      throw new ThreadError(400, 'Pick a reasoning level.');
    }
    if (!(await claudeSignedIn())) throw new ThreadError(409, SIGN_IN);
    const row = db
      .insert(threads)
      .values({
        id: randomUUID(),
        space: 'assistant',
        title: text.trim().split('\n', 1)[0]?.slice(0, 60) ?? 'New thread',
        model,
        effort: effort && effort !== 'default' ? effort : null,
        harness: 'claude',
        approvals: 'full',
      })
      .returning()
      .get();
    broadcast({ type: 'thread', thread: toThread(row) });
    run(row.id, text);
    return toThread(need(row.id));
  }

  function send(id: string, text: unknown) {
    need(id);
    const body = message(text);
    if (busy.has(id) || deleted.has(id)) {
      throw new ThreadError(409, 'Claude is still working on the last message.');
    }
    run(id, body);
  }

  async function remove(id: string) {
    need(id);
    const { container, home, work } = names(id);
    deleted.add(id);
    try {
      sessions.delete(id);
      // Removing the sandbox ends a running turn, so the wait below is short.
      await sb.remove(container);
      await chains.get(id);
      await sb.remove(container);
      // The turn that was cut short may have renewed the login in this home.
      await syncLogin(home).catch(() => {});
      await sb.removeVolume(home);
      await sb.removeVolume(work);
      db.delete(threads).where(eq(threads.id, id)).run();
      chains.delete(id);
      broadcast({ type: 'thread_deleted', threadId: id });
    } finally {
      deleted.delete(id);
    }
  }

  function get(id: string): ThreadDetail {
    const row = need(id);
    const items = new Map<string, TimelineItem>();
    for (const event of db.select().from(events).where(eq(events.threadId, id)).orderBy(events.seq).all()) {
      items.set(event.itemId, event.data as TimelineItem);
    }
    for (const item of turns.get(id)?.open.values() ?? []) items.set(item.id, item);
    return { thread: toThread(row), items: [...items.values()] };
  }

  const list = (): Thread[] =>
    db
      .select()
      .from(threads)
      .where(eq(threads.space, 'assistant'))
      .orderBy(desc(threads.updatedAt))
      .all()
      .map(toThread);

  // Asks Claude itself, in a throwaway sandbox. Later sessions keep the answer fresh.
  async function probe(): Promise<ThreadOptions> {
    const container = `${prefix}-options`;
    const home = `${container}-home`;
    await sb.remove(container);
    try {
      await syncLogin(home);
      await sb.create(container, { home }, true);
      await sb.start(container);
      const acp = await connect(container, () => {});
      remember(await acp.call('session/new', SESSION));
    } finally {
      await sb.remove(container);
      await syncLogin(home).catch(() => {});
      await sb.removeVolume(home).catch(() => {});
    }
    if (!options) throw new Error('Claude did not list its models.');
    return options;
  }

  async function getOptions(): Promise<ThreadOptions> {
    if (options) return options;
    if (!(await claudeSignedIn())) throw new ThreadError(409, SIGN_IN);
    probing ??= probe().finally(() => {
      probing = undefined;
    });
    return probing;
  }

  // A new sign-in replaces the login, and may be another account with other models.
  function loginChanged() {
    loginVersion++;
    options = undefined;
  }

  // Sessions live in this process, so sandboxes and turns from an earlier run are over.
  function start() {
    db.update(threads).set({ status: 'failed' }).where(eq(threads.status, 'working')).run();
    sb.removeThreadContainers().catch(() => {});
  }

  async function close() {
    stopped = true;
    sessions.clear();
    await sb.removeThreadContainers().catch(() => {});
  }

  return { options: getOptions, list, get, create, send, remove, loginChanged, start, close };
}

export type Threads = ReturnType<typeof createThreads>;

export function threadRoutes(t: Threads) {
  return new Hono()
    .onError((error, c) => {
      if (error instanceof ThreadError) return c.json({ error: error.message }, error.status);
      console.error(`threads: ${error.message}`);
      return c.json({ error: 'Something went wrong. Check that Docker is running.' }, 500);
    })
    .get('/options', async (c) => c.json(await t.options()))
    .get('/', (c) => c.json(t.list()))
    .post('/', async (c) => c.json(await t.create(await c.req.json().catch(() => ({}))), 201))
    .get('/:id', (c) => c.json(t.get(c.req.param('id'))))
    .post('/:id/messages', async (c) => {
      t.send(c.req.param('id'), (await c.req.json().catch(() => ({}))).text);
      return c.body(null, 202);
    })
    .delete('/:id', async (c) => {
      await t.remove(c.req.param('id'));
      return c.body(null, 204);
    });
}
