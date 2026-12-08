import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import { createProjects } from '../src/server/projects.ts';
import * as schema from '../src/server/schema.ts';
import { createApp } from '../src/server/server.ts';
import type { Branches, Project } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const temp = (name: string) => mkdtempSync(join(tmpdir(), `frencrew-${name}-`));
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

function setup() {
  const { db } = openDb(temp('projects'));
  const projects = createProjects(db);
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
  return { db, projects, call, add };
}

describe('projects', () => {
  it('adds a git repo by its folder, and nothing else', async () => {
    const t = setup();
    const repo = makeRepo();
    expect((await t.add('relative/path')).status).toBe(400);
    expect((await t.add(join(repo, 'missing'))).body.error).toBe('That folder does not exist.');
    expect((await t.add(temp('plain'))).body.error).toBe('That folder is not a git repo.');
    expect((await t.add(join(repo, 'sub'))).body.error).toContain(`Add the repo itself: ${repo}`);

    const added = await t.add(`${repo}/`);
    expect(added).toMatchObject({ status: 201, body: { name: basename(repo), path: repo } });
    expect((await t.add(repo)).status).toBe(409);
    expect(await (await t.call('GET', '')).json()).toEqual([added.body]);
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
});
