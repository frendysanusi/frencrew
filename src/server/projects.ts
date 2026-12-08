import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type { Branches, Project } from '../shared/types.ts';
import * as schema from './schema.ts';

const { projects, threads } = schema;
const run = promisify(execFile);

export class ProjectError extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// frencrew only reads a repo. Hooks and the programs a repo's config can name stay off,
// no lock or index refresh is written, and git fetches nothing that is missing.
const GIT = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' };
const short = (ref: string) => ref.replace(/^refs\/heads\//, '');
const args = (path: string, rest: string[]) => ['-C', path, ...GIT, ...rest];

async function git(path: string, ...rest: string[]) {
  const { stdout } = await run('git', args(path, rest), { env: ENV, maxBuffer: 16 * 2 ** 20 });
  return stdout.trim();
}

export type Projects = ReturnType<typeof createProjects>;

export function createProjects(db: BetterSQLite3Database<typeof schema>) {
  const toProject = (row: typeof projects.$inferSelect): Project => ({
    id: row.id,
    name: row.name,
    path: row.path,
  });

  function need(id: string) {
    const row = db.select().from(projects).where(eq(projects.id, id)).get();
    if (!row) throw new ProjectError(404, 'No such project.');
    return row;
  }

  const list = (): Project[] => db.select().from(projects).orderBy(projects.name).all().map(toProject);

  async function add(input: unknown): Promise<Project> {
    if (typeof input !== 'string' || !isAbsolute(input.trim())) {
      throw new ProjectError(400, 'Type the full path of the folder, starting with /.');
    }
    let path: string;
    try {
      path = realpathSync(input.trim());
    } catch {
      throw new ProjectError(400, 'That folder does not exist.');
    }
    const top = await git(path, 'rev-parse', '--show-toplevel').catch(() => '');
    if (!top) throw new ProjectError(400, 'That folder is not a git repo.');
    if (realpathSync(top) !== path) {
      throw new ProjectError(400, `That folder is inside a repo. Add the repo itself: ${top}`);
    }
    if (db.select().from(projects).where(eq(projects.path, path)).get()) {
      throw new ProjectError(409, 'That repo is already a project.');
    }
    return toProject(
      db
        .insert(projects)
        .values({ id: randomUUID(), name: basename(path), path })
        .returning()
        .get(),
    );
  }

  // Only the record goes. The folder is the user's.
  function remove(id: string) {
    need(id);
    if (db.select().from(threads).where(eq(threads.projectId, id)).get()) {
      throw new ProjectError(409, "Delete this project's conversations first.");
    }
    db.delete(projects).where(eq(projects.id, id)).run();
  }

  // The project's folder, if it is still the repo that was added. If the repo moved away,
  // git would otherwise answer for whatever repo the folder is inside.
  async function repo(id: string) {
    const { path } = need(id);
    try {
      if (realpathSync(await git(path, 'rev-parse', '--show-toplevel')) === path) return path;
    } catch {}
    throw new ProjectError(409, 'The repo could not be read. Check that the folder still exists.');
  }

  async function branches(id: string): Promise<Branches> {
    const path = await repo(id);
    const [refs, head] = await Promise.all([
      git(path, 'for-each-ref', '--format=%(refname)', 'refs/heads'),
      git(path, 'symbolic-ref', '-q', 'HEAD').catch(() => ''),
    ]);
    const names = refs.split('\n').filter(Boolean).map(short);
    // A new repo's checked-out branch has no commit yet, so there is nothing to start from.
    return { branches: names, current: names.includes(short(head)) ? short(head) : null };
  }

  // What a thread's sandbox starts from: the branch's commits as a bundle, and who commits there.
  // Only committed work is in a bundle, so local edits and untracked files stay behind.
  async function source(id: string, branch: string) {
    const path = await repo(id);
    if (!(await branches(id)).branches.includes(branch)) {
      throw new ProjectError(400, 'That branch is not in the repo.');
    }
    const [shallow, partial, format, name, email] = await Promise.all([
      git(path, 'rev-parse', '--is-shallow-repository'),
      git(path, 'config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$').catch(
        () => '',
      ),
      git(path, 'rev-parse', '--show-object-format'),
      ...['user.name', 'user.email'].map((key) => git(path, 'config', key).catch(() => '')),
    ]);
    // Their history is not all on this computer, and frencrew never fetches into your repo.
    if (shallow === 'true') {
      throw new ProjectError(400, 'This repo is a shallow clone. Run "git fetch --unshallow" in it first.');
    }
    if (partial) throw new ProjectError(400, 'This repo is a partial clone. Add a full clone instead.');
    const bundle = (): Readable =>
      spawn('git', args(path, ['bundle', 'create', '-', `refs/heads/${branch}`]), {
        env: ENV,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
    return { bundle, format, name: name || 'frencrew', email: email || 'frencrew@localhost' };
  }

  return { list, add, remove, branches, source, need: (id: string) => toProject(need(id)) };
}

export function projectRoutes(p: Projects) {
  return new Hono()
    .onError((error, c) => {
      if (error instanceof ProjectError) return c.json({ error: error.message }, error.status);
      console.error(`projects: ${error.message}`);
      return c.json({ error: 'Something went wrong.' }, 500);
    })
    .get('/', (c) => c.json(p.list()))
    .post('/', async (c) => c.json(await p.add((await c.req.json().catch(() => ({}))).path), 201))
    .get('/:id/branches', async (c) => c.json(await p.branches(c.req.param('id'))))
    .delete('/:id', (c) => {
      p.remove(c.req.param('id'));
      return c.body(null, 204);
    });
}
