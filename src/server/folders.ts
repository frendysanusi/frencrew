import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { Hono } from 'hono';
import type { FolderListing } from '../shared/types.ts';

const MAX_FOLDERS = 2000;

// The folders inside a folder of this computer, so one can be picked without typing its path: a
// browser never tells a page where a folder is. Without `given`, the home folder. Names only, and
// never a file's. Null when it cannot be read.
export function listFolders(given: unknown, home = homedir()): FolderListing | null {
  const typed = typeof given === 'string' ? given.trim() : '';
  const asked = typed === '~' || typed.startsWith('~/') ? join(home, typed.slice(1)) : typed || home;
  if (!isAbsolute(asked)) return null;
  try {
    const path = realpathSync(asked);
    const folders = readdirSync(path, { withFileTypes: true })
      // A link counts when it leads to a folder.
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          (entry.isDirectory() ||
            (entry.isSymbolicLink() &&
              statSync(join(path, entry.name), { throwIfNoEntry: false })?.isDirectory())),
      )
      .map(({ name }) => ({ name, path: join(path, name), repo: existsSync(join(path, name, '.git')) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .slice(0, MAX_FOLDERS);
    const parent = dirname(path);
    return { path, parent: parent === path ? null : parent, repo: existsSync(join(path, '.git')), folders };
  } catch {
    return null;
  }
}

export function folderRoutes() {
  return new Hono().get('/', (c) => {
    const found = listFolders(c.req.query('path'));
    return found ? c.json(found) : c.json({ error: 'That folder cannot be opened.' }, 400);
  });
}
