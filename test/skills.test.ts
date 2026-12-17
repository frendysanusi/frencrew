import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, describe as suite } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import * as schema from '../src/server/schema.ts';
import { createApp } from '../src/server/server.ts';
import { createSkills, describe, parse, scan } from '../src/server/skills.ts';
import type { SkillFolder } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `frencrew-${name}-`)));

function skill(folder: string, name: string, description = `What ${name} is for.`) {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(
    join(folder, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\nDo it.\n`,
  );
}

// Saves a repo's files as they are now, as a commit a download can fetch.
function commit(repo: string) {
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  if (!existsSync(join(repo, '.git'))) git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'skills');
}

function setup() {
  const { db } = openDb(temp('skills'));
  const own = temp('own');
  const store = temp('store');
  const remotes = temp('remotes');
  skill(own, 'report');
  const skills = createSkills(db, own, store, (repo) => [`file://${join(remotes, repo)}`]);
  const app = createApp(TOKEN, null, undefined, undefined, undefined, skills);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`http://${HOST}/api/skills${path}`, {
      method,
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  for (const id of ['work', 'home'])
    db.insert(schema.projects)
      .values({ id, name: id, path: `/${id}` })
      .run();
  const names = (projectId: string | null) => skills.mounts(projectId).map((mount) => mount.name);
  return { db, skills, call, names, store, remotes };
}

suite('skills', () => {
  it('reads what a skill is for from the top of its SKILL.md', () => {
    expect(describe('---\nname: a\ndescription: One line.\n---\nbody')).toBe('One line.');
    expect(describe('---\nname: a\ndescription: >\n  Folded over\n  two lines.\nother: x\n---\n')).toBe(
      'Folded over two lines.',
    );
    expect(describe('---\ndescription: "Quoted: with a colon"\n---\n')).toBe('Quoted: with a colon');
    expect(describe('No block at the top.\ndescription: not this')).toBe('');
  });

  it('finds the skills of a folder, directly inside or under skills/, and follows no link', () => {
    const folder = temp('folder');
    skill(folder, 'top');
    skill(join(folder, 'skills'), 'nested');
    skill(join(folder, 'skills'), 'top', 'The second of this name.');
    mkdirSync(join(folder, 'no-skill-file'));
    skill(folder, 'bad name');
    const elsewhere = temp('elsewhere');
    skill(elsewhere, 'outside');
    symlinkSync(join(elsewhere, 'outside'), join(folder, 'linked'));
    mkdirSync(join(folder, 'linked-file'));
    symlinkSync(join(elsewhere, 'outside', 'SKILL.md'), join(folder, 'linked-file', 'SKILL.md'));

    const found = scan(folder);
    expect([...found.keys()].sort()).toEqual(['nested', 'top']);
    expect(found.get('top')).toEqual({
      path: join(folder, 'top'),
      description: 'What top is for.',
      readable: true,
    });
    expect(scan(join(folder, 'nowhere')).size).toBe(0);

    // Nor a `skills` folder, or the folder itself, that has become a link to somewhere else.
    const sly = temp('sly');
    symlinkSync(elsewhere, join(sly, 'skills'));
    expect(scan(sly).size).toBe(0);
    const swapped = join(temp('swapped'), 'folder');
    symlinkSync(elsewhere, swapped);
    expect(scan(swapped).size).toBe(0);
  });

  it('says so when the sandbox, which runs as another user, cannot read a skill', async () => {
    const t = setup();
    const folder = temp('folder');
    for (const name of ['open', 'closed-folder', 'closed-file']) skill(folder, name);
    chmodSync(join(folder, 'closed-folder'), 0o700);
    chmodSync(join(folder, 'closed-file', 'SKILL.md'), 0o600);
    const added = (await t.call('POST', '', { path: folder })).body as SkillFolder;
    expect(added.skills.map((s) => [s.name, Boolean(s.error)])).toEqual([
      ['closed-file', true],
      ['closed-folder', true],
      ['open', false],
    ]);
    expect(added.skills[0]?.error).toContain('chmod');
    expect(t.names(null)).toEqual(['open']);
  });

  it('adds a folder by its path, and removes only its record', async () => {
    const t = setup();
    const folder = temp('folder');
    for (const path of [undefined, 'relative/path', join(folder, 'nowhere'), folder]) {
      expect((await t.call('POST', '', { path })).status).toBe(400);
    }
    skill(folder, 'mine');
    const added = await t.call('POST', '', { path: `${folder}/` });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      path: folder,
      scope: 'all',
      skills: [{ name: 'mine', description: 'What mine is for.', scope: 'all', projectIds: [] }],
    });
    expect((await t.call('POST', '', { path: folder })).status).toBe(409);

    expect((await t.call('DELETE', `/${added.body.id}`)).status).toBe(204);
    expect((await t.call('GET', '')).body).toEqual([]);
    expect(scan(folder).size).toBe(1);
    expect((await t.call('DELETE', `/${added.body.id}`)).status).toBe(404);
  });

  it('gives a conversation the skills for everywhere and those for its project', async () => {
    const t = setup();
    const folder = temp('folder');
    for (const name of ['personal', 'company', 'unused']) skill(folder, name);
    const { id } = (await t.call('POST', '', { path: folder })).body as SkillFolder;
    const all = ['company', 'personal', 'unused'];
    expect([t.names(null), t.names('work')]).toEqual([all, all]);

    expect((await t.call('PUT', `/${id}/company`, { scope: 'projects', projectIds: ['work'] })).status).toBe(
      200,
    );
    expect((await t.call('PUT', `/${id}/unused`, { scope: 'off' })).status).toBe(200);
    expect(t.names(null)).toEqual(['personal']);
    expect(t.names('home')).toEqual(['personal']);
    expect(t.names('work')).toEqual(['company', 'personal']);
    expect(t.skills.mounts('work')[0]).toEqual({ name: 'company', path: join(folder, 'company') });

    // Chosen projects with none chosen is nowhere, and the projects of another setting are dropped.
    await t.call('PUT', `/${id}/company`, { scope: 'projects', projectIds: [] });
    expect(t.names('work')).toEqual(['personal']);
    await t.call('PUT', `/${id}/company`, { scope: 'all', projectIds: ['work'] });
    expect(((await t.call('GET', '')).body as SkillFolder[])[0]?.skills[0]).toMatchObject({ projectIds: [] });

    for (const [name, body] of [
      ['company', { scope: 'sometimes' }],
      ['company', { scope: 'projects', projectIds: ['nope'] }],
      ['company', {}],
    ] as const) {
      expect((await t.call('PUT', `/${id}/${name}`, body)).status).toBe(400);
    }
    expect((await t.call('PUT', `/${id}/absent`, { scope: 'off' })).status).toBe(404);
    expect((await t.call('PUT', '/nope/company', { scope: 'off' })).status).toBe(404);

    // A project that is removed is no longer one a skill is limited to.
    await t.call('PUT', `/${id}/company`, { scope: 'projects', projectIds: ['work', 'home'] });
    t.db.delete(schema.projects).where(undefined).run();
    expect(((await t.call('GET', '')).body as SkillFolder[])[0]?.skills[0]).toMatchObject({
      scope: 'projects',
      projectIds: [],
    });
  });

  it("starts a folder's skills from its default, also the ones that appear later", async () => {
    const t = setup();
    const folder = temp('folder');
    skill(folder, 'first');
    const { id } = (await t.call('POST', '', { path: folder, scope: 'off' })).body as SkillFolder;
    expect(t.names(null)).toEqual([]);
    await t.call('PUT', `/${id}/first`, { scope: 'all' });
    skill(folder, 'later');
    expect(t.names(null)).toEqual(['first']);
    expect((await t.call('PATCH', `/${id}`, { scope: 'all' })).status).toBe(200);
    expect(t.names(null)).toEqual(['first', 'later']);
    expect((await t.call('PATCH', `/${id}`, { scope: 'projects' })).status).toBe(400);
  });

  it('uses the first of two skills with one name, and never one named like its own', async () => {
    const t = setup();
    const [one, two] = [temp('one'), temp('two')];
    skill(one, 'shared');
    skill(two, 'shared');
    skill(two, 'report');
    skill(two, 'only');
    await t.call('POST', '', { path: one });
    await t.call('POST', '', { path: two });
    expect(t.skills.mounts(null)).toEqual([
      { name: 'shared', path: join(one, 'shared') },
      { name: 'only', path: join(two, 'only') },
    ]);
    const second = ((await t.call('GET', '')).body as SkillFolder[])[1];
    expect(second?.skills.map((s) => [s.name, s.hiddenBy])).toEqual([
      ['only', undefined],
      ['report', 'frencrew'],
      ['shared', one],
    ]);
  });

  it('carries on when a folder or a skill is gone', async () => {
    const t = setup();
    const [kept, moved] = [temp('kept'), temp('moved')];
    skill(kept, 'stays');
    skill(kept, 'goes');
    skill(moved, 'away');
    await t.call('POST', '', { path: kept });
    await t.call('POST', '', { path: moved });
    renameSync(moved, `${moved}-elsewhere`);
    rmSync(join(kept, 'goes'), { recursive: true });

    expect(t.names(null)).toEqual(['stays']);
    const folders = (await t.call('GET', '')).body as SkillFolder[];
    expect(folders.find((folder) => folder.path === kept)?.error).toBeUndefined();
    expect(folders.find((folder) => folder.path === moved)).toMatchObject({
      skills: [],
      error: 'This folder cannot be read. Check that it still exists.',
    });
  });

  it('reads a folder, a GitHub repo or an npx skills line from what was typed', () => {
    expect(parse(' /home/me/my skills ')).toEqual({ path: '/home/me/my skills' });
    for (const typed of [
      'acme/tools',
      'github.com/acme/tools',
      'https://github.com/acme/tools.git',
      'https://github.com/acme/tools/',
      'git@github.com:acme/tools.git',
      'npx skills add acme/tools',
      'pnpm dlx skills a https://github.com/acme/tools -g -y',
      "npx skills add acme/tools --skill '*'",
      'npx skills@latest add -g acme/tools',
      'https://github.com/acme/tools?tab=readme-ov-file',
    ]) {
      expect(parse(typed), typed).toEqual({ repo: 'acme/tools' });
    }
    expect(parse('acme/tools@v1.2')).toEqual({ repo: 'acme/tools', after: 'v1.2' });
    expect(parse('https://github.com/acme/tools/tree/main/skills/review')).toEqual({
      repo: 'acme/tools',
      ref: 'main',
      under: 'skills/review',
    });
    expect(parse('npx skills add acme/tools -a claude-code --skill review "tidy" -y')).toEqual({
      repo: 'acme/tools',
      only: ['review', 'tidy'],
    });
    expect(parse('npx skills add acme/tools --skill=review,tidy')).toEqual({
      repo: 'acme/tools',
      only: ['review', 'tidy'],
    });
    expect(parse('https://skills.sh/acme/tools/review')).toEqual({ repo: 'acme/tools', only: ['review'] });
    for (const typed of [
      '',
      'tools',
      'acme/tools --upload-pack=x',
      'acme/tools@-x',
      'https://example.com/a/b',
    ])
      expect(parse(typed), typed).toBeNull();
  });

  it('takes the skills under .claude/skills, or else a folder that is itself a skill', () => {
    const folder = join(temp('single'), 'solo');
    skill(join(folder, '..'), 'solo');
    skill(join(folder, '.claude', 'skills'), 'inner');
    expect([...scan(folder).keys()]).toEqual(['inner']);
    rmSync(join(folder, '.claude'), { recursive: true });
    expect(scan(folder).get('solo')?.path).toBe(folder);
  });

  it('downloads a GitHub repo, updates it on request and deletes it when removed', async () => {
    const { call, names, store, remotes } = setup();
    const repo = join(remotes, 'acme', 'tools');
    skill(join(repo, 'skills'), 'review');
    skill(join(repo, 'skills'), 'tidy');
    commit(repo);

    const added = await call('POST', '', { path: 'npx skills add acme/tools' });
    expect(added.status).toBe(201);
    const folder = added.body as SkillFolder;
    expect(folder.source).toBe('acme/tools');
    expect(folder.path.startsWith(join(store, folder.id))).toBe(true);
    expect(names(null)).toEqual(['review', 'tidy']);
    expect((await call('POST', '', { path: 'https://github.com/Acme/tools' })).status).toBe(409);

    await call('PUT', `/${folder.id}/tidy`, { scope: 'off' });
    skill(join(repo, 'skills'), 'review', 'Now better.');
    skill(join(repo, 'skills'), 'fresh');
    commit(repo);
    expect(names(null)).toEqual(['review']);
    const updated = await call('POST', `/${folder.id}/update`);
    expect(updated.status).toBe(200);
    const [after] = updated.body as SkillFolder[];
    expect(after?.skills.map((s) => [s.name, s.scope, s.description])).toEqual([
      ['fresh', 'all', 'What fresh is for.'],
      ['review', 'all', 'Now better.'],
      ['tidy', 'off', 'What tidy is for.'],
    ]);

    expect((await call('DELETE', `/${folder.id}`)).status).toBe(204);
    expect(readdirSync(store)).toEqual([]);
    expect(existsSync(join(repo, 'skills', 'review', 'SKILL.md'))).toBe(true);
  });

  it('switches on only the skills that were named, by --skill, a link to a folder or @', async () => {
    const { call, names, remotes } = setup();
    for (const name of ['one', 'two', 'three']) {
      skill(join(remotes, 'acme', name, 'skills'), `review-${name}`);
      skill(join(remotes, 'acme', name, 'skills'), `tidy-${name}`);
      commit(join(remotes, 'acme', name));
    }
    const on = (body: unknown) =>
      (body as SkillFolder).skills.filter((s) => s.scope === 'all' && !s.hiddenBy).map((s) => s.name);

    const one = await call('POST', '', { path: 'npx skills add acme/one --skill tidy-one' });
    expect([(one.body as SkillFolder).scope, on(one.body)]).toEqual(['off', ['tidy-one']]);
    const two = await call('POST', '', { path: 'https://github.com/acme/two/tree/main/skills/review-two' });
    expect([(two.body as SkillFolder).source, on(two.body)]).toEqual(['acme/two@main', ['review-two']]);
    const three = await call('POST', '', { path: 'acme/three@tidy-three' });
    expect([(three.body as SkillFolder).source, on(three.body)]).toEqual(['acme/three', ['tidy-three']]);
    expect(names(null)).toEqual(['tidy-one', 'review-two', 'tidy-three']);

    execFileSync('git', ['-C', join(remotes, 'acme', 'one'), 'tag', 'v1']);
    await call('DELETE', `/${(one.body as SkillFolder).id}`);
    const pinned = await call('POST', '', { path: 'acme/one@v1' });
    expect([(pinned.body as SkillFolder).source, on(pinned.body)]).toEqual([
      'acme/one@v1',
      ['review-one', 'tidy-one'],
    ]);
    await call('DELETE', `/${(pinned.body as SkillFolder).id}`);
    expect(await call('POST', '', { path: 'acme/one@v9' })).toEqual({
      status: 400,
      body: { error: 'No branch, tag or skill named v9 in acme/one.' },
    });
  });

  it('keeps nothing of a download that failed or had no such skill', async () => {
    const { call, store, remotes } = setup();
    skill(join(remotes, 'acme', 'tools'), 'review');
    commit(join(remotes, 'acme', 'tools'));
    mkdirSync(join(remotes, 'acme', 'empty'), { recursive: true });
    writeFileSync(join(remotes, 'acme', 'empty', 'README.md'), 'No skills.\n');
    commit(join(remotes, 'acme', 'empty'));

    expect(await call('POST', '', { path: 'acme/missing' })).toEqual({
      status: 400,
      body: {
        error:
          'Could not download acme/missing. Check the name, and that git on this computer can read the repo.',
      },
    });
    expect((await call('POST', '', { path: 'acme/empty' })).status).toBe(400);
    expect(await call('POST', '', { path: 'npx skills add acme/tools -s other' })).toEqual({
      status: 400,
      body: { error: 'No skill named other there.' },
    });
    expect((await call('POST', '', { path: 'not a repo' })).status).toBe(400);
    expect(readdirSync(store)).toEqual([]);
    expect((await call('GET', '')).body).toEqual([]);
  });
});
