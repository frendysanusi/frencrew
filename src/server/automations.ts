import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type { Automation, Automations as Listed } from '../shared/types.ts';
import { PICKED } from './providers.ts';
import { SKILLS_DIR } from './sandbox.ts';
import * as schema from './schema.ts';
import { ThreadError, type Threads, VALUE } from './threads.ts';

const { automations, automationRuns, projects } = schema;
// The most runs that may start in a day, over all automations.
export const MAX_RUNS = 20;
// Added to a run's message, so that it ends by saying whether it found something.
export const REPORT = 'When you are done, finish with the report skill.';
// simplification: frennn loads no skills, so its runs are sent what the report skill says. Drop
// this when frennn reads skills itself.
const reportSkill = () =>
  `\n\n${readFileSync(join(SKILLS_DIR, 'report', 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '')}`;
const MAX_MESSAGE = 100_000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CAPPED = `All ${MAX_RUNS} automation runs for today are used.`;

export class AutomationError extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = typeof automations.$inferSelect;
type Input = Record<string, unknown>;
type Deps = {
  db: BetterSQLite3Database<typeof schema>;
  threads: Pick<Threads, 'create'>;
  now?: () => Date;
  tickMs?: number;
};

const two = (n: number) => String(n).padStart(2, '0');
// A moment as this computer's clock shows it: the day of the week, "HH:MM", and the date with it.
function local(at: Date) {
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const date = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return { day: at.getDay(), time, due: `${date} ${time}` };
}

export function createAutomations({ db, threads, now = () => new Date(), tickMs = 30_000 }: Deps) {
  function need(id: string) {
    const row = db.select().from(automations).where(eq(automations.id, id)).get();
    if (!row) throw new AutomationError(404, 'No such automation.');
    return row;
  }

  // What may be saved, from what was sent. `base` is the automation being edited.
  function read(input: Input, base?: Row) {
    const given = <K extends keyof Row>(key: K) => (input[key] === undefined ? base?.[key] : input[key]);
    const name = given('name');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
      throw new AutomationError(400, 'Give it a name of up to 80 characters.');
    }
    const message = given('message');
    if (typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE) {
      throw new AutomationError(400, 'Write the message to send.');
    }
    const projectId = given('projectId') ?? null;
    const branch = projectId === null ? null : given('branch');
    if (projectId !== null) {
      const known =
        typeof projectId === 'string' && db.select().from(projects).where(eq(projects.id, projectId)).get();
      if (!known || typeof branch !== 'string' || !branch || branch.length > 200) {
        throw new AutomationError(400, 'Pick a project and a branch.');
      }
    }
    const harness = given('harness') ?? base?.harness ?? 'claude';
    const model = given('model');
    const known = harness === 'claude' || harness === 'codex' || harness === 'frennn';
    // Whether a provider still has a frennn model is checked when a run starts.
    if (!known || typeof model !== 'string' || !(harness === 'frennn' ? PICKED : VALUE).test(model)) {
      throw new AutomationError(400, 'Pick a model.');
    }
    const effort = (harness !== 'frennn' && given('effort')) || null;
    if (effort !== null && (typeof effort !== 'string' || !VALUE.test(effort))) {
      throw new AutomationError(400, 'Pick a reasoning level.');
    }
    // Codex cannot ask before it acts in a sandbox, and frennn only asks or does not. With nobody
    // there to answer, both have full access.
    const approvals = harness !== 'claude' ? 'full' : (given('approvals') ?? base?.approvals ?? 'auto');
    if (approvals !== 'auto' && approvals !== 'full') {
      throw new AutomationError(400, 'Pick Auto or Full access. Nobody is there to answer Ask first.');
    }
    const files = given('files') ?? base?.files ?? 'read_write';
    if (files !== 'read_write' && files !== 'read_only')
      throw new AutomationError(400, 'Pick a files setting.');
    const network = given('network') ?? base?.network ?? 'open';
    if (network !== 'open' && network !== 'offline') {
      throw new AutomationError(400, 'Pick a network setting.');
    }
    const days = input.days === undefined ? base?.days.split(',').map(Number) : input.days;
    const weekdays = Array.isArray(days) ? [...new Set(days)].sort() : [];
    if (!weekdays.length || !weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
      throw new AutomationError(400, 'Pick at least one day.');
    }
    const time = given('time');
    if (typeof time !== 'string' || !TIME.test(time)) throw new AutomationError(400, 'Pick a time.');
    const enabled = given('enabled') ?? base?.enabled ?? true;
    if (typeof enabled !== 'boolean') throw new AutomationError(400, 'On or off.');
    return {
      name: name.trim(),
      message,
      space: projectId === null ? ('assistant' as const) : ('projects' as const),
      projectId: projectId as string | null,
      branch: branch as string | null,
      harness: harness as Row['harness'],
      model,
      effort: effort as string | null,
      approvals: approvals as Row['approvals'],
      files: files as Row['files'],
      network: network as Row['network'],
      days: weekdays.join(','),
      time,
      enabled,
    };
  }

  function toAutomation(row: Row): Automation {
    const last = db
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, row.id))
      .orderBy(desc(automationRuns.createdAt))
      .get();
    const { space: _space, createdAt: _createdAt, days, ...rest } = row;
    return {
      ...rest,
      days: days.split(',').map(Number),
      ...(last && { lastRun: { at: last.createdAt.getTime(), threadId: last.threadId, error: last.error } }),
    };
  }

  function runsLeft() {
    const at = now();
    const midnight = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    const started = db
      .select({ n: sql<number>`count(*)` })
      .from(automationRuns)
      .where(and(gte(automationRuns.createdAt, midnight), isNull(automationRuns.error)))
      .get();
    return Math.max(0, MAX_RUNS - (started?.n ?? 0));
  }

  const list = (): Listed => ({
    automations: db.select().from(automations).orderBy(automations.createdAt).all().map(toAutomation),
    runsLeft: runsLeft(),
  });

  function create(input: Input) {
    const row = db
      .insert(automations)
      .values({ id: randomUUID(), ...read(input) })
      .returning()
      .get();
    return toAutomation(row);
  }

  function update(id: string, input: Input) {
    const row = db
      .update(automations)
      .set(read(input, need(id)))
      .where(eq(automations.id, id))
      .returning()
      .get();
    return toAutomation(row);
  }

  // Its threads stay, and so do its runs, which still count toward today's cap.
  function remove(id: string) {
    need(id);
    db.delete(automations).where(eq(automations.id, id)).run();
  }

  // Starts one run. It is written down first, once per automation and due time, because starting
  // a thread can take longer than a tick. Returns the run, or nothing when that one already ran.
  async function start(row: Row, due: string | null) {
    const id = randomUUID();
    const run = db
      .insert(automationRuns)
      .values({ id, automationId: row.id, due, error: runsLeft() ? null : CAPPED, createdAt: now() })
      .onConflictDoNothing()
      .returning()
      .get();
    if (!run || run.error) return run;
    const note = (values: { threadId?: string; error?: string }) =>
      db.update(automationRuns).set(values).where(eq(automationRuns.id, id)).returning().get();
    try {
      const thread = await threads.create({
        text: `${row.message}\n\n${REPORT}${row.harness === 'frennn' ? reportSkill() : ''}`,
        title: row.name,
        automationId: row.id,
        harness: row.harness,
        model: row.model,
        effort: row.effort,
        approvals: row.approvals,
        files: row.files,
        network: row.network,
        projectId: row.projectId,
        branch: row.branch,
      });
      return note({ threadId: thread.id });
    } catch (error) {
      if (!(error instanceof ThreadError)) console.error(`automation ${row.id}: ${(error as Error).message}`);
      const why = error instanceof ThreadError ? error.message : 'Check that Docker is running.';
      return note({ error: `The run could not start. ${why}` });
    }
  }

  async function runNow(id: string) {
    const row = need(id);
    if (!runsLeft()) throw new AutomationError(409, CAPPED);
    const ran = await start(row, null);
    if (!ran?.threadId) throw new AutomationError(409, ran?.error ?? 'The run could not start.');
    return { threadId: ran.threadId };
  }

  // Runs still starting their thread, which can take minutes while the sandbox image builds.
  const starting = new Set<Promise<unknown>>();

  // Starts what is due this minute, without waiting for an earlier minute's runs. A time that
  // passed while nothing ticked is not made up for. Resolves once this minute's runs have started.
  function tick() {
    const { day, time, due } = local(now());
    const rows = db.select().from(automations).where(eq(automations.enabled, true)).all();
    const runs = rows
      .filter((row) => row.time === time && row.days.split(',').includes(String(day)))
      .map((row) => {
        const run = start(row, due).catch((error) =>
          console.error(`automations: ${(error as Error).message}`),
        );
        starting.add(run);
        return run.finally(() => starting.delete(run));
      });
    return Promise.all(runs);
  }

  let timer: NodeJS.Timeout | undefined;
  function listen() {
    void tick();
    timer = setInterval(tick, tickMs);
    timer.unref();
  }

  async function close() {
    clearInterval(timer);
    await Promise.all(starting);
  }

  return { list, create, update, remove, runNow, tick, start: listen, close };
}

export type Automations = ReturnType<typeof createAutomations>;

export function automationRoutes(a: Automations) {
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Input;
  return new Hono()
    .onError((error, c) => {
      if (error instanceof AutomationError) return c.json({ error: error.message }, error.status);
      console.error(`automations: ${error.message}`);
      return c.json({ error: 'Something went wrong.' }, 500);
    })
    .get('/', (c) => c.json(a.list()))
    .post('/', async (c) => c.json(a.create(await body(c)), 201))
    .patch('/:id', async (c) => c.json(a.update(c.req.param('id'), await body(c))))
    .delete('/:id', (c) => {
      a.remove(c.req.param('id'));
      return c.body(null, 204);
    })
    .post('/:id/run', async (c) => c.json(await a.runNow(c.req.param('id')), 201));
}
