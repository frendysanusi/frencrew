import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { Hono } from 'hono';
import type { Skill, SkillFolder, SkillScope } from '../shared/types.ts';
import * as schema from './schema.ts';

const { projects, skillFolders, skillProjects, skills } = schema;
// A skill is known to the CLIs by its folder's name, which also becomes part of a path in the sandbox.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPES = ['all', 'projects', 'off'];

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

// The skills in a folder: each folder with a SKILL.md in it, directly inside or under `skills/`.
// A link is never followed, so a skill is always part of the folder that was added.
// `readable`: by the sandbox, which runs as another user than the one the files belong to.
// Only the skill's own folder is mounted there, so the folders above it do not matter.
export function scan(folder: string) {
  const found = new Map<string, { path: string; description: string; readable: boolean }>();
  const others = (path: string, bits: number) => (lstatSync(path).mode & bits) === bits;
  for (const parent of [folder, join(folder, 'skills')]) {
    let names: string[];
    try {
      // Still the folder that was added, and not a link to another one.
      if (realpathSync(folder) !== folder || !lstatSync(parent).isDirectory()) continue;
      names = readdirSync(parent).sort();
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
export function createSkills(db: BetterSQLite3Database<typeof schema>, own: string) {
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
      .orderBy(skillFolders.createdAt, skillFolders.id)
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
          if (!hiddenBy) taken.set(name, folder.path);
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
          scope: folder.scope,
          skills: here,
          ...(!readable && { error: 'This folder cannot be read. Check that it still exists.' }),
        };
      });
  }

  function add(input: { path?: unknown; scope?: unknown }): SkillFolder {
    if (typeof input.path !== 'string' || !isAbsolute(input.path.trim())) {
      throw new SkillError(400, 'Type the full path of the folder, starting with /.');
    }
    let path: string;
    try {
      path = realpathSync(input.path.trim());
      if (!lstatSync(path).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new SkillError(400, 'That folder does not exist.');
    }
    if (scan(path).size === 0) {
      throw new SkillError(400, 'No skills found there. A skill is a folder with a SKILL.md file in it.');
    }
    if (db.select().from(skillFolders).where(eq(skillFolders.path, path)).get()) {
      throw new SkillError(409, 'That folder is already added.');
    }
    const id = randomUUID();
    db.insert(skillFolders)
      .values({ id, path, scope: input.scope === 'off' ? 'off' : 'all' })
      .run();
    return list().find((folder) => folder.id === id) as SkillFolder;
  }

  // Only the record goes, with what was chosen for its skills. The folder is the user's.
  function remove(id: string) {
    need(id);
    db.delete(skillFolders).where(eq(skillFolders.id, id)).run();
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

  return { list, add, remove, setDefault, set, mounts };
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
    .post('/', async (c) => c.json(s.add(await body(c)), 201))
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
