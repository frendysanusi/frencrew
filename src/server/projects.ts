import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type { Branches, Project, ProjectRepo } from '../shared/types.ts';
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

// How far below a project's folder its repos are looked for, and how many are taken.
const MAX_DEPTH = 3;
const MAX_REPOS = 20;
// A repo's place in the folder also becomes a path in the sandbox and a word in its scripts.
const DIR = /^[\w.-]+(\/[\w.-]+)*$/;
const SKIPPED = new Set(['node_modules', 'vendor', 'dist', 'build', 'target']);

// The git repos below a folder that is not one itself, as paths inside it, nearest first. What is
// inside a repo is that repo's, so the search does not go into one. Hidden folders, links and
// folders of installed packages are passed over.
export function nestedRepos(folder: string) {
  const found: string[] = [];
  let level = [''];
  for (let depth = 1; depth <= MAX_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const parent of level) {
      let names: string[];
      try {
        names = readdirSync(join(folder, parent)).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        const dir = parent ? `${parent}/${name}` : name;
        if (name.startsWith('.') || SKIPPED.has(name) || !DIR.test(dir)) continue;
        if (!lstatSync(join(folder, dir), { throwIfNoEntry: false })?.isDirectory()) continue;
        if (existsSync(join(folder, dir, '.git'))) found.push(dir);
        else next.push(dir);
      }
    }
    level = next;
  }
  return found.slice(0, MAX_REPOS);
}

// A repo to clone, as typed: `owner/repo` on GitHub, or the address git takes, over https or ssh.
// Nothing else is a transport frencrew will run. `page`: where it is on the web, when that is known.
export function remoteOf(typed: string) {
  const text = typed.trim().replace(/\/+$/, '');
  const [, short] = /^([\w.-]+\/[\w.-]+?)(\.git)?$/.exec(text) ?? [];
  const url = short ? `https://github.com/${short}.git` : text;
  if (!/^(https:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)[\w.@:/~+-]+$/.test(url) || url.length > 300) return null;
  const [, host, path] =
    /^(?:https:\/\/|ssh:\/\/(?:[\w.-]+@)?|[\w.-]+@)([\w.-]+)[:/](.+?)(\.git)?$/.exec(url) ?? [];
  if (!host || !path) return null;
  return { url, name: path.split('/').at(-1) as string, page: `https://${host}/${path}` };
}

const GITHUB = 'github.com';

// The repo on GitHub that a git address names, as `owner/name` in lowercase.
export function gitHubRepo(address: string) {
  const page = (remoteOf(address)?.page ?? '').toLowerCase();
  const at = `https://${GITHUB}/`;
  // The last two parts of the path: an ssh address may have a port before them.
  return page.startsWith(at) ? page.slice(at.length).split('/').slice(-2).join('/') : null;
}

// Answers git's question for a password with the token in the environment.
const HELPER = '!f() { echo username=x-access-token; echo "password=$FRENCREW_GITHUB_TOKEN"; }; f';
const CLONE_MS = 15 * 60_000;
const FETCH_MS = 30_000;
const PUSH_MS = 5 * 60_000;
// A remote is not asked again for this long.
const FRESH_MS = 20_000;
// Only these ways to a remote, whatever a repo's config says.
const REMOTE_ENV = { ...ENV, GIT_ALLOW_PROTOCOL: 'https:ssh' };
const said = (error: unknown) =>
  String((error as { stderr?: string }).stderr ?? (error as Error).message)
    .replace(/https:\/\/[^@\s/]+@/g, 'https://')
    .trim()
    .split('\n')
    .at(-1)
    ?.slice(0, 200);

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

// `remotes`: for projects cloned from a remote. `clones` is the folder their clones are kept in:
// without it, none can be added. `env` is added to git's when it talks to a remote, and a remote
// is not asked twice within `freshMs`.
export function createProjects(
  db: BetterSQLite3Database<typeof schema>,
  remotes: {
    clones?: string;
    env?: Record<string, string>;
    freshMs?: number;
    // A GitHub sign-in of frencrew's own, when there is one. Otherwise git signs in as it does for the user.
    token?: () => Promise<string | null>;
  } = {},
) {
  const { clones, freshMs = FRESH_MS } = remotes;
  const remoteEnv = { ...REMOTE_ENV, ...remotes.env };

  // Runs git against a remote. With a sign-in of frencrew's own, GitHub over https is answered
  // with its token for this one command: it is in the command's environment, never in a file,
  // an argument or the clone's config.
  async function online(rest: string[], timeout: number, path?: string) {
    const token = await remotes.token?.().catch(() => null);
    const login = token
      ? [
          ...['-c', `credential.https://${GITHUB}.helper=`],
          ...['-c', `credential.https://${GITHUB}.helper=${HELPER}`],
        ]
      : [];
    return run('git', [...(path ? ['-C', path] : []), ...GIT, ...login, ...rest], {
      env: { ...remoteEnv, ...(token && { FRENCREW_GITHUB_TOKEN: token }) },
      timeout,
    });
  }
  const toProject = (row: typeof projects.$inferSelect): Project => ({
    id: row.id,
    name: row.name,
    path: row.path,
    ...(row.remote && { remote: row.remote }),
  });
  // When each remote was last asked for its branches.
  const fetched = new Map<string, number>();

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
    if (top && realpathSync(top) !== path) {
      throw new ProjectError(400, `That folder is inside a repo. Add the repo itself: ${top}`);
    }
    // A folder that is no repo is a project for the repos in it.
    if (!top && nestedRepos(path).length === 0) {
      throw new ProjectError(400, 'There is no git repo in that folder or in the folders inside it.');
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

  // Adds a repo that is not on this computer: frencrew keeps a clone of its own, without files.
  // Git reaches the remote as it does for the user, with their credentials, which stay on the host.
  async function clone(input: unknown): Promise<Project> {
    const remote = typeof input === 'string' ? remoteOf(input) : null;
    if (!remote || !clones) {
      throw new ProjectError(400, 'Type a GitHub repo as owner/repo, or a git address over https or ssh.');
    }
    if (db.select().from(projects).where(eq(projects.remote, remote.url)).get()) {
      throw new ProjectError(409, 'That repo is already a project.');
    }
    const id = randomUUID();
    mkdirSync(clones, { recursive: true, mode: 0o700 });
    const path = join(realpathSync(clones), `${id}.git`);
    try {
      await online(['clone', '-q', '--bare', '--', remote.url, path], CLONE_MS);
      // Its branches are the remote's branches.
      await git(path, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*');
    } catch (error) {
      rmSync(path, { recursive: true, force: true });
      throw new ProjectError(
        400,
        `The repo could not be cloned: ${said(error)}. Check that git on this computer can read it.`,
      );
    }
    return toProject(
      db.insert(projects).values({ id, name: remote.name, path, remote: remote.url }).returning().get(),
    );
  }

  // Asks a project's remote for new commits, unless it was asked a moment ago. A remote that
  // cannot be reached leaves the clone as it is.
  async function fetch(id: string) {
    const { path, remote } = need(id);
    if (!remote || Date.now() - (fetched.get(id) ?? 0) < freshMs) return;
    fetched.set(id, Date.now());
    await online(['fetch', '-q', 'origin'], FETCH_MS, path).catch((error) =>
      console.error(`projects: fetching ${remote} failed: ${said(error)}`),
    );
  }

  // Sends a branch that was just made to the project's remote, and says where it is on the web.
  // Nothing for a project that is a folder. If it cannot be sent, the branch is taken back.
  async function publish(id: string, name: string) {
    const { path, remote } = need(id);
    if (!remote) return null;
    const ref = `refs/heads/${name}`;
    try {
      await online(['push', '-q', 'origin', `${ref}:${ref}`], PUSH_MS, path);
    } catch (error) {
      await git(path, 'update-ref', '-d', ref).catch(() => {});
      throw new ProjectError(
        409,
        `The branch could not be pushed: ${said(error)}. Check that git on this computer can push to the repo.`,
      );
    }
    const page = remoteOf(remote)?.page;
    const github = page?.startsWith('https://github.com/');
    // `url`: where a pull request for the branch is opened.
    return { url: github ? `${page}/compare/${encodeURIComponent(name)}?expand=1` : null };
  }

  // Only the record goes for a folder, which is the user's. A clone of frencrew's own goes with it.
  function remove(id: string) {
    const { path, remote } = need(id);
    if (db.select().from(threads).where(eq(threads.projectId, id)).get()) {
      throw new ProjectError(409, "Delete this project's conversations first.");
    }
    if (db.select().from(automations).where(eq(automations.projectId, id)).get()) {
      throw new ProjectError(409, "Delete this project's automations first.");
    }
    db.delete(projects).where(eq(projects.id, id)).run();
    if (remote && clones && path.startsWith(`${realpathSync(clones)}/`)) {
      rmSync(path, { recursive: true, force: true });
    }
  }

  const top = async (path: string) => {
    try {
      return realpathSync(await git(path, 'rev-parse', '--show-toplevel')) === path;
    } catch {
      return false;
    }
  };

  // Where the project's repos are inside its folder: '' when the folder is a repo itself, and
  // otherwise the repos found below it, as they are now.
  async function dirs(id: string) {
    const { path, remote } = need(id);
    if (remote || (await top(path))) return [''];
    if (!existsSync(path)) {
      throw new ProjectError(409, 'The repo could not be read. Check that the folder still exists.');
    }
    return nestedRepos(path);
  }

  // The folder of one of the project's repos, if it is still the repo that was added or found.
  // If a repo moved away, git would otherwise answer for whatever repo the folder is inside.
  async function repo(id: string, dir = '') {
    const { path, remote } = need(id);
    if (remote) {
      const bare = await git(path, 'rev-parse', '--is-bare-repository').catch(() => '');
      if (dir === '' && bare === 'true') return path;
      throw new ProjectError(
        409,
        'The copy of the repo could not be read. Remove the project and add it again.',
      );
    }
    const folder = dir ? join(path, dir) : path;
    // Only a place where a repo was found: never one a path could be made to name.
    try {
      const known = dir === '' || nestedRepos(path).includes(dir);
      if (known && realpathSync(folder) === folder && (await top(folder))) return folder;
    } catch {}
    throw new ProjectError(409, 'The repo could not be read. Check that the folder still exists.');
  }

  // Where each repo on GitHub is among the projects: the project, and the repo's place in its
  // folder. A repo in a folder of the user's is known by its `origin`.
  async function onGitHub() {
    const origins = await Promise.all(
      list().map(async ({ id, remote }) => {
        if (remote) return [{ projectId: id, dir: '', origin: remote }];
        const places = await dirs(id).catch(() => []);
        return Promise.all(
          places.map(async (dir) => ({
            projectId: id,
            dir,
            origin: await repo(id, dir)
              .then((path) => git(path, 'remote', 'get-url', 'origin'))
              .catch(() => ''),
          })),
        );
      }),
    );
    const found = new Map<string, { projectId: string; dir: string }>();
    for (const { origin, ...place } of origins.flat()) {
      const name = gitHubRepo(origin);
      if (name && !found.has(name)) found.set(name, place);
    }
    return found;
  }

  // Every repo of the project with its branches. One that cannot be read is left out.
  async function repos(id: string): Promise<ProjectRepo[]> {
    await fetch(id);
    const found = await Promise.all(
      (await dirs(id)).map((dir) =>
        branches(id, dir).then(
          (read) => [{ dir, ...read }],
          () => [],
        ),
      ),
    );
    if (found.flat().length === 0) {
      throw new ProjectError(409, 'The repo could not be read. Check that the folder still exists.');
    }
    return found.flat();
  }

  async function branches(id: string, dir = ''): Promise<Branches> {
    const path = await repo(id, dir);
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
  async function source(id: string, branch: string, dir = '') {
    const path = await repo(id, dir);
    if (!(await branches(id, dir)).branches.includes(branch)) {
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
    return { bundle, format, ...(await identity(id, dir)) };
  }

  // The commit a branch is at now, or null when the branch or the repo is gone.
  async function tip(id: string, branch: string, dir = '') {
    try {
      await fetch(id);
      return await git(await repo(id, dir), 'rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`);
    } catch {
      return null;
    }
  }

  // A bundle of the branch's commits that a copy holding the commit `have` lacks: all of them when
  // the branch no longer builds on `have`.
  async function since(id: string, branch: string, have: string, dir = '') {
    const path = await repo(id, dir);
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
  // A name a new branch can have in the repo: well-formed, and not that of a branch that is there.
  async function free(id: string, given: unknown, dir = '') {
    const path = await repo(id, dir);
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
      throw new ProjectError(409, `That branch already exists${dir ? ` in ${dir}` : ''}. Pick another name.`);
    }
    return { path, name, ref };
  }

  async function bring(id: string, given: unknown, bundle: string, bases: string[], dir = '') {
    const { path, name, ref } = await free(id, given, dir);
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

  // A branch name for work titled `title` that none of the repos at `among` has yet.
  async function suggest(id: string, title: string, among = ['']) {
    const paths = await Promise.all(among.map((dir) => repo(id, dir)));
    const refs = await Promise.all(
      paths.flatMap((path) => [
        git(path, 'for-each-ref', '--format=%(refname)', 'refs/heads'),
        git(path, 'worktree', 'list', '--porcelain').then((trees) => trees.replaceAll('branch ', '')),
      ]),
    );
    const taken = new Set(refs.join('\n').toLowerCase().split('\n'));
    const name = branchName(title) || 'frencrew';
    // Also free of names it would sit inside or hold, as `a` and `a/b` cannot both be branches.
    // Nor a name that points at another branch, which is not among the refs when that one is gone.
    const alias = async (candidate: string) =>
      (
        await Promise.all(
          paths.map((path) => git(path, 'symbolic-ref', '-q', `refs/heads/${candidate}`).catch(() => '')),
        )
      ).some(Boolean);
    const unused = async (candidate: string) =>
      !(await alias(candidate)) &&
      ![...taken].some(
        (ref) =>
          `${ref}/`.startsWith(`refs/heads/${candidate}/`) ||
          `refs/heads/${candidate}/`.startsWith(`${ref}/`),
      );
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name}-${n}`;
      if (await unused(candidate)) return candidate;
    }
  }

  // Who commits in the repo.
  async function identity(id: string, dir = '') {
    const path = await repo(id, dir);
    const [name, email] = await Promise.all(
      ['user.name', 'user.email'].map((key) => git(path, 'config', key).catch(() => '')),
    );
    return { name: name || 'frencrew', email: email || 'frencrew@localhost' };
  }

  return {
    list,
    add,
    clone,
    publish,
    remove,
    onGitHub,
    branches,
    repos,
    source,
    tip,
    since,
    free,
    bring,
    suggest,
    identity,
    need: (id: string) => toProject(need(id)),
  };
}

export function projectRoutes(p: Projects) {
  return (
    new Hono()
      .onError((error, c) => {
        if (error instanceof ProjectError) return c.json({ error: error.message }, error.status);
        console.error(`projects: ${error.message}`);
        return c.json({ error: 'Something went wrong.' }, 500);
      })
      .get('/', (c) => c.json(p.list()))
      .post('/', async (c) => {
        const { path, repo } = await c.req.json().catch(() => ({}));
        return c.json(repo === undefined ? await p.add(path) : await p.clone(repo), 201);
      })
      // Of the project's first repo: the one there is, unless the project is a folder of several.
      .get('/:id/branches', async (c) => {
        const [first] = await p.repos(c.req.param('id'));
        return c.json({ branches: first?.branches ?? [], current: first?.current ?? null });
      })
      .get('/:id/repos', async (c) => c.json(await p.repos(c.req.param('id'))))
      .delete('/:id', (c) => {
        p.remove(c.req.param('id'));
        return c.body(null, 204);
      })
  );
}
