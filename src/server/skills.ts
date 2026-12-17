import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type { Skill, SkillFolder, SkillScope } from '../shared/types.ts';
import { ENV, GIT } from './projects.ts';
import * as schema from './schema.ts';

const { projects, skillFolders, skillProjects, skills } = schema;
// A skill is known to the CLIs by its folder's name, which also becomes part of a path in the sandbox.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPES = ['all', 'projects', 'off'];
const run = promisify(execFile);
const REPO =
  /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*?)(?:\.git)?(?:@([A-Za-z0-9][A-Za-z0-9._/-]*)|\/tree\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:\/(.+?))?)?\/?$/;
const SKILLS_SH =
  /^(?:https?:\/\/)?skills\.sh\/([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*)(?:\/([^/]+))?\/?$/;

export class SkillError extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// What a SKILL.md says the skill is for: the `description` of the block at its top, which may run
// over several indented lines.
export function describe(text: string) {
  const [, head = ''] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text) ?? [];
  const [, first = '', rest = ''] = /^description:[ \t]*(.*)((?:\r?\n[ \t]+.*)*)/m.exec(head) ?? [];
  const lines = [first.replace(/^[>|][+-]?$/, ''), ...rest.split(/\r?\n/)].map((line) => line.trim());
  return lines
    .filter(Boolean)
    .join(' ')
    .replace(/^(["'])(.*)\1$/, '$2')
    .slice(0, 500);
}

// What was typed to add skills: a folder on this computer, or a GitHub repo as its name, its link
// or the `npx skills add` line that names it. Nothing of that line is run.
// `ref`: a branch, tag or commit. `under`: only the skills below this folder of the repo.
// `only`: only the skills of these names. `after`: what stood after `owner/repo@`, which is a
// ref or the name of a skill.
export function parse(text: string) {
  const typed = text.trim();
  if (isAbsolute(typed)) return { path: typed };
  const words = typed.split(/\s+/).map((word) => word.replace(/^(["'])(.*)\1$/, '$2'));
  const at = words.findIndex(
    (word, i) => /^skills(@.+)?$/.test(word) && ['add', 'a'].includes(words[i + 1] ?? ''),
  );
  if (at < 0 && words.length > 1) return null;
  const rest = at < 0 ? words : words.slice(at + 2);
  const first = Math.max(
    0,
    rest.findIndex((word) => !word.startsWith('-')),
  );
  const source = (rest[first] ?? '').replace(/^(https?:\/\/[^?#]*)[?#].*$/, '$1');
  const flags = rest.filter((_, i) => i !== first);
  const only: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const [, joined] = /^--skill=(.+)$/.exec(flags[i] as string) ?? [];
    if (joined) only.push(joined);
    if (flags[i] !== '-s' && flags[i] !== '--skill') continue;
    while (i + 1 < flags.length && !flags[i + 1]?.startsWith('-')) only.push(flags[++i] as string);
  }
  const names = only.flatMap((name) => name.split(',')).filter((name) => name && name !== '*');
  if (isAbsolute(source)) return { path: source, ...(names.length && { only: names }) };
  const [, listed, skill] = SKILLS_SH.exec(source) ?? [];
  if (listed) return { repo: listed, only: skill ? [skill] : names.length ? names : undefined };
  const [, repo, after, branch, under] = REPO.exec(source) ?? [];
  if (!repo) return null;
  return {
    repo,
    ...(branch && { ref: branch }),
    ...(after && { after }),
    ...(under && { under }),
    ...(names.length && { only: names }),
  };
}

// The skills in a folder: each folder with a SKILL.md directly inside or under `skills/`,
// `.claude/skills/` or `.agents/skills/`. When there is none, the folder itself if it has one.
// A link is never followed, so a skill is always part of the folder that was added.
// `readable`: by the sandbox, which runs as another user than the one the files belong to.
// Only the skill's own folder is mounted there, so the folders above it do not matter.
export function scan(folder: string) {
  const found = new Map<string, { path: string; description: string; readable: boolean }>();
  const others = (path: string, bits: number) => (lstatSync(path).mode & bits) === bits;
  const inside = ['', 'skills', '.claude/skills', '.agents/skills'].map((part) => join(folder, part));
  for (const parent of [...inside, dirname(folder)]) {
    let names: string[];
    try {
      // Still the folder that was added, and not a link to another one.
      if (realpathSync(folder) !== folder || !lstatSync(parent).isDirectory()) continue;
      if (parent === dirname(folder) && found.size) continue;
      names = parent === dirname(folder) ? [basename(folder)] : readdirSync(parent).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(parent, name);
      try {
        if (!NAME.test(name) || found.has(name) || !lstatSync(path).isDirectory()) continue;
        if (!lstatSync(join(path, 'SKILL.md')).isFile()) continue;
        found.set(name, {
          path,
          description: describe(readFileSync(join(path, 'SKILL.md'), 'utf8')),
          readable: others(path, 0o005) && others(join(path, 'SKILL.md'), 0o004),
        });
      } catch {}
    }
  }
  return found;
}

export type Skills = ReturnType<typeof createSkills>;

// `own`: the folder of frencrew's own skills, which every sandbox gets and whose names are taken.
// `store`: where downloaded repos are kept. `remote`: where git finds a repo, first that works.
export function createSkills(
  db: BetterSQLite3Database<typeof schema>,
  own: string,
  store: string,
  remote = (repo: string) => [`https://github.com/${repo}.git`, `git@github.com:${repo}.git`],
) {
  function need(id: string) {
    const row = db.select().from(skillFolders).where(eq(skillFolders.id, id)).get();
    if (!row) throw new SkillError(404, 'No such skill folder.');
    return row;
  }

  // Every folder with its skills as they are on disk now, oldest folder first. Of two skills
  // with one name, the first is used.
  function list(): SkillFolder[] {
    const taken = new Map([...scan(own).keys()].map((name) => [name, 'frencrew']));
    const chosen = db.select().from(skills).all();
    const limits = db.select().from(skillProjects).all();
    return db
      .select()
      .from(skillFolders)
      .orderBy(skillFolders.createdAt, sql`rowid`)
      .all()
      .map((folder) => {
        let readable = true;
        try {
          readable = lstatSync(folder.path).isDirectory();
        } catch {
          readable = false;
        }
        const here: Skill[] = [...scan(folder.path)].map(([name, { path, description, readable }]) => {
          const mine = (row: { folderId: string; name: string }) =>
            row.folderId === folder.id && row.name === name;
          const hiddenBy = taken.get(name);
          if (!hiddenBy) taken.set(name, folder.source ?? folder.path);
          return {
            name,
            description,
            scope: chosen.find(mine)?.scope ?? folder.scope,
            projectIds: limits.filter(mine).map((row) => row.projectId),
            ...(hiddenBy && { hiddenBy }),
            ...(!readable && {
              error: `A sandbox cannot read this skill: its files are closed to other users. To open them: chmod -R o+rX ${path}`,
            }),
          };
        });
        return {
          id: folder.id,
          path: folder.path,
          ...(folder.source && { source: folder.source }),
          scope: folder.scope,
          skills: here,
          ...(!readable && { error: 'This folder cannot be read. Check that it still exists.' }),
        };
      });
  }

  // The newest commit of a repo's branch, tag or commit, with none of its history. Git LFS, which
  // a repo's own files can ask for, stays off.
  async function fetch(dir: string, repo: string, ref = 'HEAD') {
    const lfs = ['smudge=', 'process=', 'required=false'].flatMap((set) => ['-c', `filter.lfs.${set}`]);
    const git = (...rest: string[]) =>
      run('git', ['-C', dir, ...GIT, ...lfs, ...rest], {
        env: { ...ENV, GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' },
        timeout: 120_000,
      });
    let failure: unknown;
    for (const url of remote(repo)) {
      try {
        await git('fetch', '-q', '--depth', '1', '--no-tags', url, ref);
        await git('checkout', '-q', '--force', '--detach', 'FETCH_HEAD');
        return;
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  // `only`: the skills that start switched on, when not all of them do.
  function insert(row: { id: string; path: string; source?: string }, off: boolean, only?: string[]) {
    db.transaction((tx) => {
      tx.insert(skillFolders)
        .values({ ...row, scope: off || only ? 'off' : 'all' })
        .run();
      for (const name of off ? [] : (only ?? [])) {
        tx.insert(skills).values({ folderId: row.id, name, scope: 'all' }).run();
      }
    });
    return list().find((folder) => folder.id === row.id) as SkillFolder;
  }

  function chosen(found: ReturnType<typeof scan>, only?: string[], under?: string) {
    if (found.size === 0) {
      throw new SkillError(400, 'No skills found there. A skill is a folder with a SKILL.md file in it.');
    }
    const missing = only?.find((name) => !found.has(name));
    if (missing) throw new SkillError(400, `No skill named ${missing} there.`);
    if (only || under === undefined) return only;
    const names = [...found].filter(([, skill]) => `${skill.path}${sep}`.startsWith(`${under}${sep}`));
    if (names.length === 0) throw new SkillError(400, 'No skills found in that folder of the repo.');
    return names.map(([name]) => name);
  }

  async function download(
    want: Extract<NonNullable<ReturnType<typeof parse>>, { repo: string }>,
    off: boolean,
  ) {
    const refuseTwice = () => {
      const same = (source: string | null) =>
        source?.split('@')[0]?.toLowerCase() === want.repo.toLowerCase();
      if (
        db
          .select()
          .from(skillFolders)
          .all()
          .some((row) => same(row.source))
      ) {
        throw new SkillError(409, 'That repo is already added. Its skills are listed below.');
      }
    };
    refuseTwice();
    const id = randomUUID();
    const dir = join(store, id, basename(want.repo));
    try {
      mkdirSync(dir, { recursive: true });
      await run('git', ['init', '-q', dir], { env: ENV });
      let { ref, only } = want;
      await fetch(dir, want.repo, ref);
      const path = realpathSync(dir);
      // After `@`: the name of a skill, or else a branch, tag or commit.
      if (want.after && scan(path).has(want.after)) only = [want.after];
      else if (want.after) {
        ref = want.after;
        await fetch(dir, want.repo, ref).catch(() => {
          throw new SkillError(400, `No branch, tag or skill named ${ref} in ${want.repo}.`);
        });
      }
      const names = chosen(scan(path), only, want.under && join(path, want.under));
      // Another request may have added it during the download.
      refuseTwice();
      return insert({ id, path, source: ref ? `${want.repo}@${ref}` : want.repo }, off, names);
    } catch (error) {
      rmSync(join(store, id), { recursive: true, force: true });
      if (error instanceof SkillError) throw error;
      throw new SkillError(
        400,
        `Could not download ${want.repo}. Check the name, and that git on this computer can read the repo.`,
      );
    }
  }

  // `path`: what was typed, which `parse` reads.
  async function add(input: { path?: unknown; scope?: unknown }): Promise<SkillFolder> {
    const want = typeof input.path === 'string' ? parse(input.path) : null;
    if (!want) {
      throw new SkillError(
        400,
        'Type the full path of a folder, starting with /, or a GitHub repo like owner/repo.',
      );
    }
    if ('repo' in want) return download(want, input.scope === 'off');
    let path: string;
    try {
      path = realpathSync(want.path);
      if (!lstatSync(path).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new SkillError(400, 'That folder does not exist.');
    }
    const names = chosen(scan(path), want.only);
    if (db.select().from(skillFolders).where(eq(skillFolders.path, path)).get()) {
      throw new SkillError(409, 'That folder is already added.');
    }
    return insert({ id: randomUUID(), path }, input.scope === 'off', names);
  }

  // The repo as it is now. What was chosen for its skills stays.
  async function update(id: string) {
    const { path, source } = need(id);
    if (!source) throw new SkillError(400, 'Only a downloaded repo can be updated.');
    const [repo = '', ref] = source.split('@');
    try {
      await fetch(path, repo, ref);
    } catch {
      throw new SkillError(
        400,
        `Could not update ${repo}. Check that this computer is online, or remove it and add it again.`,
      );
    }
  }

  // The record goes, with what was chosen for its skills. A folder of the user's stays, and a
  // downloaded repo is deleted.
  function remove(id: string) {
    const { source } = need(id);
    db.delete(skillFolders).where(eq(skillFolders.id, id)).run();
    if (source) rmSync(join(store, id), { recursive: true, force: true });
  }

  function setDefault(id: string, scope: unknown) {
    need(id);
    if (scope !== 'all' && scope !== 'off') throw new SkillError(400, 'Pick Everywhere or Off.');
    db.update(skillFolders).set({ scope }).where(eq(skillFolders.id, id)).run();
  }

  function set(id: string, name: string, input: { scope?: unknown; projectIds?: unknown }) {
    const folder = need(id);
    if (!scan(folder.path).has(name)) throw new SkillError(404, 'No such skill in that folder.');
    if (typeof input.scope !== 'string' || !SCOPES.includes(input.scope)) {
      throw new SkillError(400, 'Pick Everywhere, Chosen projects or Off.');
    }
    const scope = input.scope as SkillScope;
    const ids = scope === 'projects' && Array.isArray(input.projectIds) ? [...new Set(input.projectIds)] : [];
    const known = new Set(
      db
        .select({ id: projects.id })
        .from(projects)
        .all()
        .map((row) => row.id),
    );
    if (!ids.every((given) => typeof given === 'string' && known.has(given))) {
      throw new SkillError(400, 'One of those projects is not in frencrew.');
    }
    db.transaction((tx) => {
      tx.insert(skills)
        .values({ folderId: id, name, scope })
        .onConflictDoUpdate({ target: [skills.folderId, skills.name], set: { scope } })
        .run();
      tx.delete(skillProjects)
        .where(and(eq(skillProjects.folderId, id), eq(skillProjects.name, name)))
        .run();
      for (const projectId of ids as string[]) {
        tx.insert(skillProjects).values({ folderId: id, name, projectId }).run();
      }
    });
  }

  // The user's skills a conversation gets, with where each is on this computer: those set to
  // everywhere, and those set to its project. `null`: a conversation without a project.
  function mounts(projectId: string | null) {
    return list().flatMap((folder) => {
      const paths = scan(folder.path);
      return folder.skills
        .filter(
          (skill) =>
            !skill.hiddenBy &&
            !skill.error &&
            (skill.scope === 'all' ||
              (skill.scope === 'projects' && projectId !== null && skill.projectIds.includes(projectId))),
        )
        .map((skill) => ({ name: skill.name, path: paths.get(skill.name)?.path as string }));
    });
  }

  return { list, add, update, remove, setDefault, set, mounts };
}

export function skillRoutes(s: Skills) {
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  return new Hono()
    .onError((error, c) => {
      if (error instanceof SkillError) return c.json({ error: error.message }, error.status);
      console.error(`skills: ${error.message}`);
      return c.json({ error: 'Something went wrong.' }, 500);
    })
    .get('/', (c) => c.json(s.list()))
    .post('/', async (c) => c.json(await s.add(await body(c)), 201))
    .post('/:id/update', async (c) => {
      await s.update(c.req.param('id'));
      return c.json(s.list());
    })
    .patch('/:id', async (c) => {
      s.setDefault(c.req.param('id'), (await body(c)).scope);
      return c.json(s.list());
    })
    .put('/:id/:name', async (c) => {
      s.set(c.req.param('id'), c.req.param('name'), await body(c));
      return c.json(s.list());
    })
    .delete('/:id', (c) => {
      s.remove(c.req.param('id'));
      return c.body(null, 204);
    });
}
