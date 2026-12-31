import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type { Branches, Project } from '../shared/types.ts';
import * as schema from './schema.ts';

const { automations, projects, threads } = schema;
const run = promisify(execFile);

export class ProjectError extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// frencrew only reads a repo, except to add a branch you asked for (`bring`). Hooks and the programs
// a repo's config can name stay off, no lock or index refresh is written, and git fetches nothing
// that is missing.
export const GIT = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
export const ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1',
};
const short = (ref: string) => ref.replace(/^refs\/heads\//, '');
const args = (path: string, rest: string[]) => ['-C', path, ...GIT, ...rest];

async function git(path: string, ...rest: string[]) {
  const { stdout } = await run('git', args(path, rest), { env: ENV, maxBuffer: 16 * 2 ** 20 });
  return stdout.trim();
}

// A git bundle file: the commits it holds (`<hash> <ref>`), the ones it builds on, and where the
// pack that follows its header starts.
async function bundleHeader(file: string) {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(65536), 0, 65536, 0);
    const end = buffer.subarray(0, bytesRead).indexOf('\n\n');
    const lines = buffer.subarray(0, Math.max(end, 0)).toString().split('\n');
    if (end < 0 || !/^# v[23] git bundle$/.test(lines.shift() ?? '')) throw new Error('not a git bundle');
    return {
      heads: lines.filter((line) => /^[0-9a-f]/.test(line)),
      needs: lines.filter((line) => line[0] === '-').map((line) => line.slice(1).split(' ')[0] as string),
      pack: end + 2,
    };
  } finally {
    await handle.close();
  }
}

// A branch name made from a title: lowercase words joined by dashes.
export const branchName = (title: string) =>
  title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');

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
    if (db.select().from(automations).where(eq(automations.projectId, id)).get()) {
      throw new ProjectError(409, "Delete this project's automations first.");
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
    const [shallow, partial, format] = await Promise.all([
      git(path, 'rev-parse', '--is-shallow-repository'),
      git(path, 'config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$').catch(
        () => '',
      ),
      git(path, 'rev-parse', '--show-object-format'),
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
    return { bundle, format, ...(await identity(id)) };
  }

  // The commit a branch is at now, or null when the branch or the repo is gone.
  async function tip(id: string, branch: string) {
    try {
      return await git(await repo(id), 'rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`);
    } catch {
      return null;
    }
  }

  // A bundle of the branch's commits that a copy holding the commit `have` lacks: all of them when
  // the branch no longer builds on `have`.
  async function since(id: string, branch: string, have: string) {
    const path = await repo(id);
    const ref = `refs/heads/${branch}`;
    const builds = await git(path, 'merge-base', '--is-ancestor', have, ref).then(
      () => true,
      () => false,
    );
    return (): Readable =>
      spawn('git', args(path, ['bundle', 'create', '-', ref, ...(builds ? [`^${have}`] : [])]), {
        env: ENV,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
  }

  // Adds the branch `given` to the repo, at the one commit in the bundle file: work from a sandbox,
  // which is checked like anything fetched from a stranger. That commit must sit right on top of
  // one of `bases`, when any is known. Nothing else in the repo changes: not the files, the checked-out
  // branch or any other branch, and never a branch that is already there.
  async function bring(id: string, given: unknown, bundle: string, bases: string[]) {
    const path = await repo(id);
    const name = typeof given === 'string' ? given.trim() : '';
    if (!name) throw new ProjectError(400, 'Type a name for the branch.');
    const ref = `refs/heads/${name}`;
    const valid = await git(path, 'check-ref-format', ref).then(
      () => true,
      () => false,
    );
    if (!valid || name.length > 200 || name.startsWith('-') || name === 'HEAD') {
      throw new ProjectError(400, 'That is not a valid branch name.');
    }
    const [taken, trees, alias] = await Promise.all([
      git(path, 'for-each-ref', '--format=%(refname)', 'refs/heads'),
      git(path, 'worktree', 'list', '--porcelain'),
      git(path, 'symbolic-ref', '-q', ref).catch(() => ''),
    ]);
    // A branch that is checked out but has no commit yet is not among the refs, and creating it
    // would change what that folder has checked out. Nor is a name that points at another branch.
    if (alias || taken.split('\n').includes(ref) || trees.split('\n').includes(`branch ${ref}`)) {
      throw new ProjectError(409, 'That branch already exists. Pick another name.');
    }
    const { heads, needs, pack } = await bundleHeader(bundle);
    const [, commit] = /^([0-9a-f]{40,64}) refs\/heads\/out$/.exec(heads[0] ?? '') ?? [];
    if (heads.length !== 1 || !commit) throw new Error('the sandbox did not hand over one commit');
    for (const needed of needs) {
      await git(path, 'cat-file', '-e', `${needed}^{commit}`).catch(() => {
        throw new ProjectError(409, 'The commit this conversation started from is no longer in your repo.');
      });
    }
    // The objects only, each one checked: a fetch would not check them, and may move a branch.
    await new Promise<void>((done, fail) => {
      const said: Buffer[] = [];
      const checker = spawn('git', args(path, ['index-pack', '--stdin', '--fix-thin', '--strict']), {
        env: ENV,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      checker.stderr.on('data', (chunk) => said.push(chunk));
      checker.stdin.on('error', () => {});
      checker.on('error', fail);
      checker.on('close', (code) =>
        code === 0
          ? done()
          : fail(new Error(`the work was not accepted: ${Buffer.concat(said).toString().slice(-300)}`)),
      );
      createReadStream(bundle, { start: pack }).on('error', fail).pipe(checker.stdin);
    });
    const [, parent, more] = (await git(path, 'rev-list', '--parents', '-n', '1', commit)).split(' ');
    if (!parent || more || (bases.length && !bases.includes(parent)))
      throw new Error('the commit is not on top of where the thread started');
    // The empty value: only if no such branch was made in the meantime.
    await git(path, 'update-ref', '--no-deref', ref, commit, '').catch(() => {
      throw new ProjectError(409, 'That branch could not be created. Pick another name.');
    });
    return { branch: name, commit };
  }

  // A branch name for work titled `title` that the repo does not have yet.
  async function suggest(id: string, title: string) {
    const path = await repo(id);
    const taken = new Set(
      [
        await git(path, 'for-each-ref', '--format=%(refname)', 'refs/heads'),
        (await git(path, 'worktree', 'list', '--porcelain')).replaceAll('branch ', ''),
      ]
        .join('\n')
        .toLowerCase()
        .split('\n'),
    );
    const name = branchName(title) || 'frencrew';
    // Also free of names it would sit inside or hold, as `a` and `a/b` cannot both be branches.
    // Nor a name that points at another branch, which is not among the refs when that one is gone.
    const free = async (candidate: string) =>
      !(await git(path, 'symbolic-ref', '-q', `refs/heads/${candidate}`).catch(() => '')) &&
      ![...taken].some(
        (ref) =>
          `${ref}/`.startsWith(`refs/heads/${candidate}/`) ||
          `refs/heads/${candidate}/`.startsWith(`${ref}/`),
      );
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name}-${n}`;
      if (await free(candidate)) return candidate;
    }
  }

  // Who commits in the repo.
  async function identity(id: string) {
    const path = await repo(id);
    const [name, email] = await Promise.all(
      ['user.name', 'user.email'].map((key) => git(path, 'config', key).catch(() => '')),
    );
    return { name: name || 'frencrew', email: email || 'frencrew@localhost' };
  }

  return {
    list,
    add,
    remove,
    branches,
    source,
    tip,
    since,
    bring,
    suggest,
    identity,
    need: (id: string) => toProject(need(id)),
  };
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
