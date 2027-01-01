import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import { listFolders } from '../src/server/folders.ts';
import { branchName, createProjects, gitHubRepo, remoteOf } from '../src/server/projects.ts';
import * as schema from '../src/server/schema.ts';
import { createApp } from '../src/server/server.ts';
import type { Branches, FolderListing, Project, ProjectRepo } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
// Where it really is: on a Mac the temp folder is a link, and git names what it leads to.
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `frencrew-${name}-`)));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

// A repo with two branches, plus work that was never committed: an edit and a secrets file.
function makeRepo() {
  const repo = temp('repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Dev One');
  git(repo, 'config', 'user.email', 'dev@example.com');
  writeFileSync(join(repo, 'kept.txt'), 'committed\n');
  git(repo, 'add', 'kept.txt');
  git(repo, 'commit', '-q', '-m', 'first');
  git(repo, 'branch', 'dev');
  writeFileSync(join(repo, 'kept.txt'), 'edited, not committed\n');
  writeFileSync(join(repo, '.env'), 'SECRET=1\n');
  mkdirSync(join(repo, 'sub'));
  return repo;
}

// Every file under a folder, `.git` included, with its content and time of last change.
function fingerprint(dir: string) {
  const hash = createHash('sha256');
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const stat = statSync(path);
      hash.update(`${path}:${stat.mtimeMs}:`);
      if (stat.isDirectory()) walk(path);
      else hash.update(readFileSync(path));
    }
  };
  walk(dir);
  return hash.digest('hex');
}

// Stands in for a git host: `https://git.test/<name>` is the bare repo of that name in `remotes`.
function setup(remotes = temp('remotes')) {
  const { db } = openDb(temp('projects'));
  const clones = temp('clones');
  const projects = createProjects(db, {
    clones,
    freshMs: 0,
    env: {
      GIT_ALLOW_PROTOCOL: 'file:https',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${remotes}/.insteadOf`,
      GIT_CONFIG_VALUE_0: 'https://git.test/',
    },
  });
  const app = createApp(TOKEN, null, undefined, undefined, projects);
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`http://${HOST}/api/projects${path}`, {
      method,
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const add = async (path: unknown) => {
    const res = await call('POST', '', { path });
    return { status: res.status, body: (await res.json()) as Project & { error?: string } };
  };
  return { db, projects, call, add, remotes, clones };
}

describe('projects', () => {
  it('adds a git repo by its folder, and nothing else', async () => {
    const t = setup();
    const repo = makeRepo();
    expect((await t.add('relative/path')).status).toBe(400);
    expect((await t.add(join(repo, 'missing'))).body.error).toBe('That folder does not exist.');
    expect((await t.add(temp('plain'))).body.error).toBe(
      'There is no git repo in that folder or in the folders inside it.',
    );
    expect((await t.add(join(repo, 'sub'))).body.error).toContain(`Add the repo itself: ${repo}`);

    const added = await t.add(`${repo}/`);
    expect(added).toMatchObject({ status: 201, body: { name: basename(repo), path: repo } });
    expect((await t.add(repo)).status).toBe(409);
    expect(await (await t.call('GET', '')).json()).toEqual([added.body]);
  });

  it('takes a folder of repos as one project, and finds the repos in it', async () => {
    const t = setup();
    const folder = temp('folder');
    const put = (dir: string) => {
      mkdirSync(join(folder, dir), { recursive: true });
      renameSync(makeRepo(), join(folder, dir));
    };
    put('api');
    put('web/app');
    // Not repos of the project: inside another repo, hidden, installed, or too deep.
    put('api/inner');
    put('.hidden');
    put('node_modules/pkg');
    put('a/b/c/deep');
    writeFileSync(join(folder, 'notes.txt'), 'loose\n');
    git(join(folder, 'api'), 'checkout', '-q', 'dev');

    const { status, body } = await t.add(folder);
    expect(status).toBe(201);
    const repos = (await (await t.call('GET', `/${body.id}/repos`)).json()) as ProjectRepo[];
    expect(repos).toEqual([
      { dir: 'api', branches: ['dev', 'main'], current: 'dev' },
      { dir: 'web/app', branches: ['dev', 'main'], current: 'main' },
    ]);
    // Each repo is read where it is. A place that is not one of them is refused.
    const first = git(join(folder, 'web/app'), 'rev-parse', 'main').trim();
    expect(await t.projects.tip(body.id, 'main', 'web/app')).toBe(first);
    expect((await t.projects.source(body.id, 'dev', 'api')).name).toBe('Dev One');
    for (const dir of ['', '..', 'api/..', 'api/sub', 'nope', '.hidden']) {
      await expect(t.projects.source(body.id, 'main', dir)).rejects.toThrow('could not be read');
    }
    // A branch name is free only if every repo asked about lacks it.
    git(join(folder, 'api'), 'branch', 'fix-it');
    expect(await t.projects.suggest(body.id, 'Fix it', ['api', 'web/app'])).toBe('fix-it-2');
    expect(await t.projects.suggest(body.id, 'Fix it', ['web/app'])).toBe('fix-it');
    await expect(t.projects.free(body.id, 'fix-it', 'api')).rejects.toThrow('already exists in api');

    // A repo that is added or goes away later is found, or gone, the next time.
    renameSync(join(folder, 'api'), join(temp('away'), 'api'));
    expect(
      ((await (await t.call('GET', `/${body.id}/repos`)).json()) as ProjectRepo[]).map((r) => r.dir),
    ).toEqual(['web/app']);
  });

  it('reads a repo to clone as owner/repo or a git address, and nothing else', () => {
    expect(remoteOf(' acme/app ')).toEqual({
      url: 'https://github.com/acme/app.git',
      name: 'app',
      page: 'https://github.com/acme/app',
    });
    expect(remoteOf('https://github.com/acme/app.git/')?.page).toBe('https://github.com/acme/app');
    expect(remoteOf('git@gitlab.com:team/sub/app.git')).toMatchObject({
      url: 'git@gitlab.com:team/sub/app.git',
      name: 'app',
      page: 'https://gitlab.com/team/sub/app',
    });
    expect(remoteOf('ssh://git@host.example/x/y')?.name).toBe('y');
    for (const bad of [
      '',
      'app',
      '/home/me/app',
      'file:///repo',
      'ext::sh -c id',
      '--upload-pack=x/y',
      'http://a/b',
    ]) {
      expect(remoteOf(bad)).toBeNull();
    }
  });

  it('says which project each repo on GitHub is in, by its origin', async () => {
    expect(gitHubRepo('git@github.com:Acme/App.git')).toBe('acme/app');
    expect(gitHubRepo('https://github.com/acme/app/')).toBe('acme/app');
    // A host in capitals, and a port before the path.
    expect(gitHubRepo('git@GitHub.com:Acme/App.git')).toBe('acme/app');
    expect(gitHubRepo('ssh://git@github.com:22/Acme/App.git')).toBe('acme/app');
    expect(gitHubRepo('https://gitlab.com/acme/app.git')).toBeNull();
    expect(gitHubRepo('')).toBeNull();

    const t = setup();
    const repo = makeRepo();
    git(repo, 'remote', 'add', 'origin', 'git@github.com:Acme/App.git');
    const folder = temp('folder');
    for (const [dir, origin] of [
      ['api', 'https://github.com/acme/api.git'],
      ['web', 'https://gitlab.com/acme/web.git'],
      // Already a project of its own, which is listed first.
      ['zz', 'https://github.com/acme/app'],
    ]) {
      renameSync(makeRepo(), join(folder, dir as string));
      git(join(folder, dir as string), 'remote', 'add', 'origin', origin as string);
    }
    // Without an origin, it is no repo on GitHub.
    renameSync(makeRepo(), join(folder, 'local'));
    const one = (await t.add(repo)).body;
    const many = (await t.add(folder)).body;
    const found = await t.projects.onGitHub();
    const first = one.name < many.name ? { projectId: one.id, dir: '' } : { projectId: many.id, dir: 'zz' };
    expect([...found]).toEqual(
      expect.arrayContaining([
        ['acme/app', first],
        ['acme/api', { projectId: many.id, dir: 'api' }],
      ]),
    );
    expect(found.size).toBe(2);
  });

  it('clones a remote repo, follows it, and pushes the branches brought to it', async () => {
    const t = setup();
    const origin = join(t.remotes, 'team', 'app.git');
    const work = makeRepo();
    execFileSync('git', ['clone', '-q', '--bare', work, origin]);
    const clone = async (repo: unknown) => {
      const res = await t.call('POST', '', { repo });
      return { status: res.status, body: (await res.json()) as Project & { error?: string } };
    };
    expect((await clone('not a repo')).status).toBe(400);
    expect((await clone('https://git.test/team/missing.git')).body.error).toContain('could not be cloned');
    expect(readdirSync(t.clones)).toEqual([]);

    const { status, body } = await clone('https://git.test/team/app.git');
    expect(status).toBe(201);
    expect(body).toMatchObject({ name: 'app', remote: 'https://git.test/team/app.git' });
    expect((await clone('https://git.test/team/app.git')).status).toBe(409);
    // Its branches are the remote's, and only committed work came along.
    expect(await t.projects.repos(body.id)).toEqual([
      { dir: '', branches: ['dev', 'main'], current: 'main' },
    ]);
    const first = git(origin, 'rev-parse', 'main').trim();
    expect(await t.projects.tip(body.id, 'main')).toBe(first);

    // A commit pushed to the remote by someone else is there the next time it is asked.
    git(work, 'commit', '-q', '--allow-empty', '-m', 'theirs');
    git(work, 'push', '-q', origin, 'main');
    const second = git(origin, 'rev-parse', 'main').trim();
    expect(second).not.toBe(first);
    expect(await t.projects.tip(body.id, 'main')).toBe(second);

    // Work brought to the project goes to the remote as a branch.
    const { bundle, commit } = handedOver(body.path, second);
    await t.projects.bring(body.id, 'feature/x', bundle, [second]);
    expect(await t.projects.publish(body.id, 'feature/x')).toEqual({ url: null });
    expect(git(origin, 'rev-parse', 'feature/x').trim()).toBe(commit);
    expect(git(origin, 'rev-parse', 'main').trim()).toBe(second);

    // A branch that cannot be pushed is taken back, so the same name can be tried again.
    renameSync(origin, `${origin}.away`);
    await t.projects.bring(body.id, 'feature/y', handedOver(body.path, second).bundle, [second]);
    await expect(t.projects.publish(body.id, 'feature/y')).rejects.toThrow('could not be pushed');
    expect((await t.projects.repos(body.id))[0]?.branches).not.toContain('feature/y');

    // A project that is a folder has nothing to push to.
    const local = await t.add(makeRepo());
    expect(await t.projects.publish(local.body.id, 'main')).toBeNull();
    // Removing the project removes frencrew's clone.
    expect((await t.call('DELETE', `/${body.id}`)).status).toBe(204);
    expect(readdirSync(t.clones)).toEqual([]);
  });

  it('lists the folders of a folder, to pick one without typing its path', async () => {
    const root = temp('folders');
    mkdirSync(join(root, 'beta', '.git'), { recursive: true });
    mkdirSync(join(root, 'Alpha'));
    mkdirSync(join(root, '.hidden'));
    writeFileSync(join(root, 'file.txt'), '');
    symlinkSync(join(root, 'Alpha'), join(root, 'link'));
    expect(listFolders(root)).toEqual({
      path: root,
      parent: dirname(root),
      repo: false,
      folders: [
        { name: 'Alpha', path: join(root, 'Alpha'), repo: false },
        { name: 'beta', path: join(root, 'beta'), repo: true },
        { name: 'link', path: join(root, 'link'), repo: false },
      ],
    });
    expect(listFolders(join(root, 'beta'))).toMatchObject({ repo: true, folders: [] });
    expect(listFolders('~/x', root)).toBeNull();
    expect(listFolders('~', root)?.path).toBe(root);
    expect(listFolders(undefined, root)?.path).toBe(root);
    expect(listFolders('/')).toMatchObject({ path: '/', parent: null });
    for (const bad of ['relative', join(root, 'missing'), join(root, 'file.txt')]) {
      expect(listFolders(bad)).toBeNull();
    }

    const app = createApp(TOKEN, null);
    const get = (query: string, cookie = `${COOKIE}=${TOKEN}`) =>
      app.request(`http://${HOST}/api/folders${query}`, { headers: { host: HOST, cookie } });
    expect(((await (await get(`?path=${encodeURIComponent(root)}`)).json()) as FolderListing).path).toBe(
      root,
    );
    expect((await get('?path=nope')).status).toBe(400);
    expect((await get('', '')).status).toBe(401);
  });

  it('lists the branches and says which one is checked out', async () => {
    const t = setup();
    const { body } = await t.add(makeRepo());
    const found = (await (await t.call('GET', `/${body.id}/branches`)).json()) as Branches;
    expect(found).toEqual({ branches: ['dev', 'main'], current: 'main' });
    expect((await t.call('GET', '/nope/branches')).status).toBe(404);
  });

  it('hands over only committed work, with the identity of the repo', async () => {
    const t = setup();
    const repo = makeRepo();
    const { body } = await t.add(repo);
    const source = await t.projects.source(body.id, 'main');
    expect(source).toMatchObject({ name: 'Dev One', email: 'dev@example.com' });

    const file = join(temp('bundle'), 'repo.bundle');
    writeFileSync(file, await buffer(source.bundle()));
    const clone = join(temp('clone'), 'out');
    execFileSync('git', ['clone', '-q', '-b', 'main', file, clone]);
    expect(readdirSync(clone).sort()).toEqual(['.git', 'kept.txt']);
    expect(readFileSync(join(clone, 'kept.txt'), 'utf8')).toBe('committed\n');
    await expect(t.projects.source(body.id, 'nope')).rejects.toThrow('That branch is not in the repo.');
  });

  it('says where a branch is now, and hands over only the commits a copy lacks', async () => {
    const t = setup();
    const repo = makeRepo();
    const { body } = await t.add(repo);
    const first = git(repo, 'rev-parse', 'main').trim();
    expect(await t.projects.tip(body.id, 'main')).toBe(first);
    expect(await t.projects.tip(body.id, 'nope')).toBeNull();

    const clone = join(temp('clone'), 'out');
    const file = join(temp('bundle'), 'repo.bundle');
    writeFileSync(file, await buffer((await t.projects.source(body.id, 'main')).bundle()));
    execFileSync('git', ['clone', '-q', '-b', 'main', file, clone]);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    const second = git(repo, 'rev-parse', 'main').trim();
    expect(await t.projects.tip(body.id, 'main')).toBe(second);
    const more = join(temp('bundle'), 'more.bundle');
    writeFileSync(more, await buffer((await t.projects.since(body.id, 'main', first))()));
    // It builds on the commit the copy has, and holds nothing older.
    expect(git(clone, 'bundle', 'verify', more)).toContain('requires this ref');
    git(clone, 'fetch', '-q', more, '+refs/heads/main:refs/remotes/origin/main');
    expect(git(clone, 'rev-parse', 'origin/main').trim()).toBe(second);

    // A branch that was rewritten no longer builds on what the copy has: then all of it comes.
    git(repo, 'checkout', '-q', '--orphan', 'fresh');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'rewritten');
    git(repo, 'branch', '-f', 'main', 'fresh');
    const whole = join(temp('bundle'), 'whole.bundle');
    writeFileSync(whole, await buffer((await t.projects.since(body.id, 'main', second))()));
    git(clone, 'fetch', '-q', whole, '+refs/heads/main:refs/remotes/origin/main');
    expect(git(clone, 'log', '--format=%s', 'origin/main').trim()).toBe('rewritten');
  });

  it('leaves the repo on disk exactly as it was', async () => {
    const t = setup();
    const repo = makeRepo();
    const before = fingerprint(repo);
    const { body } = await t.add(repo);
    await t.call('GET', `/${body.id}/branches`);
    await buffer((await t.projects.source(body.id, 'dev')).bundle());
    await t.call('DELETE', `/${body.id}`);
    expect(fingerprint(repo)).toBe(before);
  });

  it('reads a branch that shares its name with a tag', async () => {
    const t = setup();
    const repo = makeRepo();
    git(repo, 'tag', 'main');
    const { body } = await t.add(repo);
    expect((await t.projects.branches(body.id)).branches).toEqual(['dev', 'main']);
    const file = join(temp('bundle'), 'repo.bundle');
    writeFileSync(file, await buffer((await t.projects.source(body.id, 'main')).bundle()));
    expect(execFileSync('git', ['bundle', 'list-heads', file], { encoding: 'utf8' })).toContain(
      'refs/heads/main',
    );
  });

  it('does not preselect a branch that has no commit', async () => {
    const t = setup();
    const repo = temp('unborn');
    git(repo, 'init', '-q', '-b', 'main');
    const { body } = await t.add(repo);
    expect(await t.projects.branches(body.id)).toEqual({ branches: [], current: null });
  });

  it('stops reading a project whose folder is no longer the repo', async () => {
    const t = setup();
    const outer = makeRepo();
    const inner = join(outer, 'inner');
    mkdirSync(inner);
    git(inner, 'init', '-q', '-b', 'inner-main');
    const { body } = await t.add(inner);
    renameSync(inner, join(temp('moved'), 'inner'));
    mkdirSync(inner);
    await expect(t.projects.branches(body.id)).rejects.toThrow('The repo could not be read.');
    await expect(t.projects.source(body.id, 'main')).rejects.toThrow('The repo could not be read.');
  });

  it('refuses a partial or shallow clone, and fetches nothing into it', async () => {
    const t = setup();
    const origin = makeRepo();
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    git(origin, 'commit', '-q', '-am', 'second');
    for (const [flag, problem] of [
      ['--filter=blob:none', 'partial clone'],
      ['--depth=1', 'shallow clone'],
    ] as const) {
      const clone = join(temp('clone'), 'repo');
      execFileSync('git', ['clone', '-q', flag, `file://${origin}`, clone]);
      const before = fingerprint(clone);
      const { body } = await t.add(clone);
      await expect(t.projects.source(body.id, 'main')).rejects.toThrow(problem);
      expect(fingerprint(clone)).toBe(before);
    }
  });

  it('says which object format the repo uses', async () => {
    const t = setup();
    const repo = temp('sha256');
    git(repo, 'init', '-q', '-b', 'main', '--object-format=sha256');
    git(repo, '-c', 'user.name=n', '-c', 'user.email=e@x', 'commit', '-q', '--allow-empty', '-m', 'first');
    const { body } = await t.add(repo);
    expect((await t.projects.source(body.id, 'main')).format).toBe('sha256');
    expect((await t.projects.source((await t.add(makeRepo())).body.id, 'main')).format).toBe('sha1');
  });

  it('is not removed while it has conversations', async () => {
    const t = setup();
    const { body } = await t.add(makeRepo());
    const thread = {
      id: 't1',
      space: 'projects',
      projectId: body.id,
      title: 't',
      model: 'm',
      harness: 'claude',
    };
    t.db
      .insert(schema.threads)
      .values(thread as typeof schema.threads.$inferInsert)
      .run();
    expect((await t.call('DELETE', `/${body.id}`)).status).toBe(409);
    t.db.delete(schema.threads).run();
    expect((await t.call('DELETE', `/${body.id}`)).status).toBe(204);
    expect(await (await t.call('GET', '')).json()).toEqual([]);
  });

  // Work a sandbox hands over: one commit on top of `base`, as a bundle of a branch named `out`.
  function handedOver(repo: string, base: string, change: (clone: string) => void = () => {}) {
    const clone = temp('clone');
    git(clone, 'init', '-q', '-b', 'work');
    git(clone, 'config', 'user.name', 'Dev One');
    git(clone, 'config', 'user.email', 'dev@example.com');
    git(clone, 'fetch', '-q', repo, 'main');
    git(clone, 'checkout', '-q', '-b', 'out', base);
    writeFileSync(join(clone, 'made.txt'), 'by the agent\n');
    git(clone, 'add', 'made.txt');
    git(clone, 'commit', '-q', '-m', 'the work');
    change(clone);
    const bundle = join(temp('bundle'), 'bundle');
    git(clone, 'bundle', 'create', '-q', bundle, 'refs/heads/out', `^${base}`);
    return { bundle, commit: git(clone, 'rev-parse', 'out').trim(), clone };
  }

  it('adds a branch with the work, and changes nothing else in the repo', async () => {
    const t = setup();
    const repo = makeRepo();
    const { id } = await t.projects.add(repo);
    const base = git(repo, 'rev-parse', 'main').trim();
    // Programs the repo could name, which must stay off.
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    for (const hook of ['reference-transaction', 'post-update', 'pre-auto-gc']) {
      writeFileSync(join(repo, '.git', 'hooks', hook), `#!/bin/sh\ntouch ${repo}/HOOK_RAN\n`, {
        mode: 0o755,
      });
    }
    const refs = () => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)');
    const before = {
      refs: refs(),
      head: git(repo, 'symbolic-ref', 'HEAD'),
      status: git(repo, 'status', '--porcelain'),
    };
    const index = statSync(join(repo, '.git', 'index')).mtimeMs;
    const { bundle, commit } = handedOver(repo, base);

    expect(await t.projects.bring(id, ' feature/x ', bundle, [base])).toEqual({
      branch: 'feature/x',
      commit,
    });
    expect(statSync(join(repo, '.git', 'index')).mtimeMs).toBe(index);
    expect(git(repo, 'rev-parse', 'feature/x').trim()).toBe(commit);
    expect(git(repo, 'show', 'feature/x:made.txt')).toBe('by the agent\n');
    expect(refs().replace(`refs/heads/feature/x ${commit}\n`, '')).toBe(before.refs);
    expect(git(repo, 'symbolic-ref', 'HEAD')).toBe(before.head);
    expect(git(repo, 'status', '--porcelain')).toBe(before.status);
    expect(readFileSync(join(repo, 'kept.txt'), 'utf8')).toBe('edited, not committed\n');
    expect(readdirSync(repo)).not.toContain('HOOK_RAN');
    expect(readdirSync(join(repo, '.git'))).not.toContain('FETCH_HEAD');

    // A name that is taken is never moved, also not forward.
    const refused = async (name: unknown, status: number) =>
      expect(await t.projects.bring(id, name, bundle, [base]).catch((e) => e.status)).toBe(status);
    await refused('feature/x', 409);
    await refused('main', 409);
    expect(git(repo, 'rev-parse', 'main').trim()).toBe(base);
    await refused('feature', 409);
    for (const name of [
      '',
      '  ',
      'a..b',
      '-x',
      'HEAD',
      'with space',
      'x.lock',
      '@{-1}',
      'a'.repeat(201),
      7,
    ]) {
      await refused(name, 400);
    }
    // Checked out, with no commit yet: not among the branches, and still not free.
    git(repo, 'worktree', 'add', '-q', '--detach', join(temp('tree'), 'w'), 'main');
    const tree = git(repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((l) => l.startsWith('worktree '))
      .at(-1)
      ?.slice(9) as string;
    git(tree, 'checkout', '-q', '--orphan', 'unborn');
    await refused('unborn', 409);
    // A name that points at another branch, which creating it would make instead.
    git(repo, 'symbolic-ref', 'refs/heads/alias', 'refs/heads/elsewhere');
    await refused('alias', 409);
    expect(git(repo, 'for-each-ref', 'refs/heads/elsewhere')).toBe('');
  });

  it('takes only one commit, on top of where the thread started, made of sound objects', async () => {
    const t = setup();
    const repo = makeRepo();
    const { id } = await t.projects.add(repo);
    const base = git(repo, 'rev-parse', 'main').trim();
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'later');
    const later = git(repo, 'rev-parse', 'main').trim();
    const failed = async (bundle: string, from: string | null) =>
      expect(
        await t.projects.bring(id, 'new', bundle, from ? [from] : []).then(
          () => 'created',
          () => 'refused',
        ),
      ).toBe('refused');

    // On top of another commit than the thread started from.
    await failed(handedOver(repo, later).bundle, base);
    // Two commits.
    const two = handedOver(repo, base, (clone) =>
      git(clone, 'commit', '-q', '--allow-empty', '-m', 'second'),
    );
    await failed(two.bundle, base);
    // A folder named .git among the files, which a checkout must never write.
    const sly = handedOver(repo, base, (clone) => {
      const blob = git(clone, 'hash-object', '-w', join(clone, 'made.txt')).trim();
      const inner = execFileSync('git', ['-C', clone, 'mktree'], {
        input: `100644 blob ${blob}\tconfig\n`,
        encoding: 'utf8',
      }).trim();
      const tree = execFileSync('git', ['-C', clone, 'mktree'], {
        input: `040000 tree ${inner}\t.git\n`,
        encoding: 'utf8',
      }).trim();
      const commit = git(clone, 'commit-tree', tree, '-p', base, '-m', 'sly').trim();
      git(clone, 'update-ref', 'refs/heads/out', commit);
    });
    await failed(sly.bundle, base);
    // Started from a commit the repo no longer has.
    const away = handedOver(repo, base, (clone) => {
      git(clone, 'checkout', '-q', '--orphan', 'elsewhere');
      git(clone, 'commit', '-q', '--allow-empty', '-m', 'root');
      const root = git(clone, 'rev-parse', 'HEAD').trim();
      git(clone, 'commit', '-q', '--allow-empty', '-m', 'on it');
      git(clone, 'update-ref', 'refs/heads/out', 'HEAD');
      git(clone, 'bundle', 'create', '-q', join(clone, 'away.bundle'), 'refs/heads/out', `^${root}`);
    });
    expect(
      await t.projects.bring(id, 'new', join(away.clone, 'away.bundle'), []).catch((e) => e.status),
    ).toBe(409);
    expect(git(repo, 'branch', '--list', 'new')).toBe('');

    // With no commit on record, any single commit on one that is in the repo will do.
    expect((await t.projects.bring(id, 'new', handedOver(repo, base).bundle, [])).branch).toBe('new');
  });

  it('suggests a branch name from a title that the repo does not have yet', async () => {
    expect(branchName('  Add subtract() & multiply to Math.js!  ')).toBe('add-subtract-multiply-to-math-js');
    expect(branchName('Café déjà vu')).toBe('cafe-deja-vu');
    expect(branchName('x'.repeat(80))).toHaveLength(50);
    expect(branchName('日本語')).toBe('');

    const t = setup();
    const repo = makeRepo();
    const { id } = await t.projects.add(repo);
    expect(await t.projects.suggest(id, 'Fix the bug')).toBe('fix-the-bug');
    git(repo, 'branch', 'fix-the-bug');
    git(repo, 'branch', 'Fix-The-Bug-2');
    expect(await t.projects.suggest(id, 'Fix the bug')).toBe('fix-the-bug-3');
    // `dev` is a branch, and a name inside `feature/x` or holding it cannot be one too.
    expect(await t.projects.suggest(id, 'Dev')).toBe('dev-2');
    git(repo, 'branch', 'feature/x');
    expect(await t.projects.suggest(id, 'feature')).toBe('feature-2');
    expect(await t.projects.suggest(id, '日本語')).toBe('frencrew');
    // A name that points at a branch that is gone is not among the branches, and still not free.
    git(repo, 'symbolic-ref', 'refs/heads/old-alias', 'refs/heads/gone');
    expect(await t.projects.suggest(id, 'Old alias')).toBe('old-alias-2');
    // Every suggestion can be brought.
    const base = git(repo, 'rev-parse', 'main').trim();
    const name = await t.projects.suggest(id, 'Fix the bug');
    expect((await t.projects.bring(id, name, handedOver(repo, base).bundle, [base])).branch).toBe(name);
  });
});
