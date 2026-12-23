import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { createAutomations, MAX_RUNS } from '../src/server/automations.ts';
import { openDb } from '../src/server/db.ts';
import { createProjects } from '../src/server/projects.ts';
import * as schema from '../src/server/schema.ts';
import { createApp } from '../src/server/server.ts';
import { ThreadError, type Threads } from '../src/server/threads.ts';
import type { Automations } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
// A Monday, a little past nine in the morning by this computer's clock.
const MONDAY = new Date(2026, 11, 14, 9, 0, 10);
const DAILY = { name: 'Morning check', message: 'Anything new?', model: 'haiku', days: [1], time: '09:00' };

function setup(db = openDb(mkdtempSync(join(tmpdir(), 'frencrew-automations-'))).db) {
  const clock = { now: new Date(MONDAY) };
  const started: Record<string, unknown>[] = [];
  // What the next thread does instead of starting: fail with this, or wait for `release`.
  const next: { fail?: Error; hold?: Promise<void> } = {};
  const threads = {
    create: async (input: Record<string, unknown>) => {
      started.push(input);
      await next.hold;
      if (next.fail) throw next.fail;
      const id = randomUUID();
      db.insert(schema.threads)
        .values({ id, space: 'assistant', title: String(input.title), model: 'haiku', harness: 'claude' })
        .run();
      return { id };
    },
  } as unknown as Pick<Threads, 'create'>;
  const automations = createAutomations({ db, threads, now: () => clock.now });
  const app = createApp(TOKEN, null, undefined, undefined, undefined, undefined, automations);
  const call = async (method: string, path = '', body?: unknown) => {
    const res = await app.request(`http://${HOST}/api/automations${path}`, {
      method,
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const list = async () => (await call('GET')).body as Automations;
  const at = (...time: [number, number, number, number, number]) => {
    clock.now = new Date(...time);
  };
  return { db, automations, started, next, call, list, at };
}

describe('automations', () => {
  it('runs on its day at its time, once, as a thread that carries its name and settings', async () => {
    const t = setup();
    const { body } = await t.call('POST', '', { ...DAILY, approvals: 'full', network: 'offline' });
    await t.automations.tick();
    await t.automations.tick();
    // A restart inside the same minute.
    await setupAgain(t).tick();

    expect(t.started).toEqual([
      expect.objectContaining({
        text: 'Anything new?\n\nWhen you are done, finish with the report skill.',
        title: 'Morning check',
        automationId: body.id,
        harness: 'claude',
        model: 'haiku',
        approvals: 'full',
        network: 'offline',
        projectId: null,
      }),
    ]);
    const listed = await t.list();
    expect(listed.runsLeft).toBe(MAX_RUNS - 1);
    expect(listed.automations[0]?.lastRun).toMatchObject({ error: null });
    expect(listed.automations[0]?.lastRun?.threadId).toBeTruthy();
  });

  it('does not run when off, on another day, or for a time that has passed', async () => {
    const t = setup();
    const { body } = await t.call('POST', '', { ...DAILY, enabled: false });
    await t.automations.tick();
    await t.call('PATCH', `/${body.id}`, { enabled: true });
    t.at(2026, 11, 15, 9, 0);
    await t.automations.tick();
    t.at(2026, 11, 14, 9, 1);
    await t.automations.tick();
    expect(t.started).toEqual([]);

    t.at(2026, 11, 21, 9, 0);
    await t.automations.tick();
    expect(t.started).toHaveLength(1);
  });

  it('runs once when starting the thread outlasts a tick', async () => {
    const t = setup();
    await t.call('POST', '', DAILY);
    let release = () => {};
    t.next.hold = new Promise((resolve) => (release = resolve));
    const first = t.automations.tick();
    const second = t.automations.tick();
    release();
    await Promise.all([first, second]);
    expect(t.started).toHaveLength(1);
  });

  it("starts the next minute's run while an earlier one is still starting", async () => {
    const t = setup();
    await t.call('POST', '', DAILY);
    await t.call('POST', '', { ...DAILY, name: 'Second', time: '09:01' });
    let release = () => {};
    t.next.hold = new Promise((resolve) => (release = resolve));
    const first = t.automations.tick();
    t.at(2026, 11, 14, 9, 1);
    const second = t.automations.tick();
    expect(t.started.map((s) => s.title)).toEqual(['Morning check', 'Second']);
    release();
    await Promise.all([first, second, t.automations.close()]);
  });

  it('starts no more than 20 runs a day over all automations, Run now included', async () => {
    const t = setup();
    const one = (await t.call('POST', '', DAILY)).body;
    const two = (await t.call('POST', '', { ...DAILY, name: 'Other', time: '09:05' })).body;
    for (let n = 0; n < MAX_RUNS - 1; n++) expect((await t.call('POST', `/${one.id}/run`)).status).toBe(201);
    expect((await t.call('DELETE', `/${one.id}`)).status).toBe(204);
    expect((await t.list()).runsLeft).toBe(1);

    expect((await t.call('POST', `/${two.id}/run`)).status).toBe(201);
    const refused = await t.call('POST', `/${two.id}/run`);
    expect(refused).toEqual({ status: 409, body: { error: 'All 20 automation runs for today are used.' } });
    t.at(2026, 11, 14, 9, 5);
    await t.automations.tick();
    expect(t.started).toHaveLength(MAX_RUNS);
    expect((await t.list()).automations[0]?.lastRun).toMatchObject({
      threadId: null,
      error: 'All 20 automation runs for today are used.',
    });

    t.at(2026, 11, 21, 9, 5);
    await t.automations.tick();
    expect(t.started).toHaveLength(MAX_RUNS + 1);
  });

  it('notes why a run could not start, without using up the day or the next run', async () => {
    const t = setup();
    const { body } = await t.call('POST', '', { ...DAILY, days: [1, 2] });
    t.next.fail = new ThreadError(409, 'Sign in to Claude in Settings first.');
    await t.automations.tick();
    expect((await t.list()).automations[0]?.lastRun).toMatchObject({
      threadId: null,
      error: 'The run could not start. Sign in to Claude in Settings first.',
    });
    expect((await t.call('POST', `/${body.id}/run`)).status).toBe(409);
    expect((await t.list()).runsLeft).toBe(MAX_RUNS);

    t.next.fail = undefined;
    t.at(2026, 11, 15, 9, 0);
    await t.automations.tick();
    expect((await t.list()).automations[0]?.lastRun?.threadId).toBeTruthy();
  });

  it('saves only what an unattended run can use', async () => {
    const t = setup();
    const refused = async (change: object) => (await t.call('POST', '', { ...DAILY, ...change })).status;
    expect(await refused({ approvals: 'ask' })).toBe(400);
    expect(await refused({ days: [] })).toBe(400);
    expect(await refused({ days: [7] })).toBe(400);
    expect(await refused({ time: '24:00' })).toBe(400);
    expect(await refused({ name: ' ' })).toBe(400);
    expect(await refused({ message: '' })).toBe(400);
    expect(await refused({ projectId: 'gone', branch: 'main' })).toBe(400);

    const codex = await t.call('POST', '', {
      ...DAILY,
      harness: 'codex',
      approvals: 'auto',
      days: [5, 1, 1],
    });
    expect(codex.body).toMatchObject({ harness: 'codex', approvals: 'full', days: [1, 5], enabled: true });
    // A model of another provider runs through frennn, which nobody is there to answer.
    const frennn = await t.call('POST', '', {
      ...DAILY,
      harness: 'frennn',
      model: 'openrouter/meta-llama/llama-3.3-70b-instruct:free',
      effort: 'high',
      approvals: 'auto',
    });
    expect([frennn.status, frennn.body]).toMatchObject([
      201,
      { harness: 'frennn', approvals: 'full', effort: null },
    ]);
    expect(await refused({ harness: 'frennn', model: 'llama' })).toBe(400);
    // frennn loads no skills, so its run is told what the report skill asks for.
    await t.call('POST', `/${frennn.body.id}/run`);
    expect(t.started.at(-1)?.text).toContain('`REPORT: nothing` only when');
    expect(t.started.at(-1)?.text).not.toContain('description:');
    expect(await refused({ harness: 'other' })).toBe(400);
    const edited = await t.call('PATCH', `/${codex.body.id}`, { time: '18:30' });
    expect(edited.body).toMatchObject({ name: 'Morning check', time: '18:30', days: [1, 5] });
    expect((await t.call('PATCH', '/nope', { time: '18:30' })).status).toBe(404);
  });

  it('keeps a project that an automation runs in', async () => {
    const t = setup();
    t.db.insert(schema.projects).values({ id: 'work', name: 'work', path: '/work' }).run();
    const { body } = await t.call('POST', '', { ...DAILY, projectId: 'work', branch: 'main' });
    const projects = createProjects(t.db);
    expect(() => projects.remove('work')).toThrow("Delete this project's automations first.");
    await t.call('DELETE', `/${body.id}`);
    projects.remove('work');
  });
});

// The same database after a restart, at the same moment.
function setupAgain(t: ReturnType<typeof setup>) {
  return createAutomations({
    db: t.db,
    threads: { create: async () => expect.fail('ran twice') } as unknown as Pick<Threads, 'create'>,
    now: () => MONDAY,
  });
}
