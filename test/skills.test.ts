import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, describe as suite } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import * as schema from '../src/server/schema.ts';
import { createApp } from '../src/server/server.ts';
import { createSkills, describe, scan } from '../src/server/skills.ts';
import type { SkillFolder } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const temp = (name: string) => mkdtempSync(join(tmpdir(), `frencrew-${name}-`));

function skill(folder: string, name: string, description = `What ${name} is for.`) {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(
    join(folder, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\nDo it.\n`,
  );
}

function setup() {
  const { db } = openDb(temp('skills'));
  const own = temp('own');
  skill(own, 'report');
  const skills = createSkills(db, own);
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
  return { db, skills, call, names };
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
    expect(folders[0]?.error).toBeUndefined();
    expect(folders[1]).toMatchObject({
      skills: [],
      error: 'This folder cannot be read. Check that it still exists.',
    });
  });
});
