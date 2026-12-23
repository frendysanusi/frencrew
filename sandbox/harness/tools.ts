import { execFile, spawn } from 'node:child_process';
import { glob, lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const MAX_OUTPUT = 30_000;
const MAX_LINES = 2000;
const MAX_FOUND = 500;
const MAX_FILE = 10 * 2 ** 20;
const BASH_MS = 120_000;

const cap = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (cut)` : text);

type Args = Record<string, unknown>;
// Instructions for a kind of task: a folder with a SKILL.md, at `path`.
export type Skill = { name: string; description: string; path: string };
// `root`: the workspace, as its real path.
export type Context = { root: string; signal: AbortSignal; skills?: Skill[] };
export type Result = {
  output: string;
  failed?: boolean;
  diff?: { path: string; oldText: string | null; newText: string };
};
export type Tool = {
  description: string;
  parameters: { type: 'object'; properties: Record<string, object>; required: string[] };
  // What the conversation shows it as: one of ACP's tool kinds.
  kind: 'read' | 'edit' | 'search' | 'execute';
  // Whether the user is asked before it runs.
  asks: boolean;
  title: (args: Args) => string;
  run: (args: Args, context: Context) => Promise<Result>;
};

// Models send arguments of the wrong type often enough that each is checked, and told about.
function text(args: Args, name: string) {
  const value = args[name];
  if (typeof value !== 'string' || !value) throw new Error(`\`${name}\` must be text.`);
  return value;
}
const optional = (args: Args, name: string) => (args[name] == null ? undefined : text(args, name));

// The full path of `path`, which must lead into the workspace once every link on it is followed.
export async function locate(root: string, path: string) {
  const outside = new Error(`${path} is outside the workspace.`);
  let existing = resolve(root, path);
  const rest: string[] = [];
  for (;;) {
    const real = await realpath(existing).catch(() => null);
    if (real !== null) {
      const full = join(real, ...rest);
      if (full !== root && !full.startsWith(root + sep)) throw outside;
      return full;
    }
    // A link to nowhere would otherwise be written through, to wherever it points.
    if ((await lstat(existing).catch(() => null))?.isSymbolicLink()) throw outside;
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
}

// Files are loaded whole, which a huge one would not survive.
async function load(full: string) {
  if ((await stat(full)).size > MAX_FILE) {
    throw new Error('That file is over 10 MB. Search it with grep, or work on it with a command.');
  }
  return readFile(full, 'utf8');
}

// The block at the top of a SKILL.md, which names and describes the skill.
const HEAD = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

// The skills in `folder`, where the sandbox links the ones this conversation was given. What each
// is for is its `description`, which may run over several indented lines: read as `describe` in
// src/server/skills.ts reads it, which the harness cannot import, as it is copied into the image alone.
export async function findSkills(folder: string) {
  const found: Skill[] = [];
  for (const name of (await readdir(folder).catch(() => [])).sort()) {
    const path = await realpath(join(folder, name)).catch(() => null);
    // One that is too large to load is not offered.
    const said = path && (await load(join(path, 'SKILL.md')).catch(() => null));
    if (!path || typeof said !== 'string') continue;
    const [, first = '', rest = ''] =
      /^description:[ \t]*(.*)((?:\r?\n[ \t]+.*)*)/m.exec(HEAD.exec(said)?.[1] ?? '') ?? [];
    const lines = [first.replace(/^[>|][+-]?$/, ''), ...rest.split(/\r?\n/)].map((line) => line.trim());
    const description = lines
      .filter(Boolean)
      .join(' ')
      .replace(/^(["'])(.*)\1$/, '$2')
      .slice(0, 500);
    found.push({ name, description, path });
  }
  return found;
}

const string = { type: 'string' };
const number = { type: 'number' };

export const TOOLS: Record<string, Tool> = {
  read: {
    description: `Read a text file. Returns up to ${MAX_LINES} lines from line \`offset\` (the first is 1).`,
    parameters: {
      type: 'object',
      properties: { path: string, offset: number, limit: number },
      required: ['path'],
    },
    kind: 'read',
    asks: false,
    title: (args) => `Read ${String(args.path)}`,
    async run(args, { root }) {
      const lines = (await load(await locate(root, text(args, 'path')))).split('\n');
      const from = Math.max(1, Number(args.offset) || 1);
      const count = Math.min(MAX_LINES, Number(args.limit) || MAX_LINES);
      const shown = lines.slice(from - 1, from - 1 + count);
      const more = lines.length - (from - 1 + shown.length);
      return { output: cap(shown.join('\n')) + (more > 0 ? `\n… (${more} more lines)` : '') };
    },
  },
  write: {
    description: 'Create a file, or replace all of an existing one. Folders are made as needed.',
    parameters: {
      type: 'object',
      properties: { path: string, content: string },
      required: ['path', 'content'],
    },
    kind: 'edit',
    asks: true,
    title: (args) => `Write ${String(args.path)}`,
    async run(args, { root, signal }) {
      const path = text(args, 'path');
      if (typeof args.content !== 'string') throw new Error('`content` must be text.');
      const full = await locate(root, path);
      const oldText = await load(full).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      signal.throwIfAborted();
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, args.content);
      return { output: `Wrote ${path}.`, diff: { path: full, oldText, newText: args.content } };
    },
  },
  edit: {
    description:
      'Replace `old` with `new` in a file. `old` must appear exactly once, so include enough of the lines around it.',
    parameters: {
      type: 'object',
      properties: { path: string, old: string, new: string },
      required: ['path', 'old', 'new'],
    },
    kind: 'edit',
    asks: true,
    title: (args) => `Edit ${String(args.path)}`,
    async run(args, { root, signal }) {
      const path = text(args, 'path');
      const old = text(args, 'old');
      if (typeof args.new !== 'string') throw new Error('`new` must be text.');
      const full = await locate(root, path);
      const oldText = await load(full);
      const at = oldText.indexOf(old);
      if (at < 0 || oldText.indexOf(old, at + 1) >= 0) {
        throw new Error(
          at >= 0
            ? `\`old\` appears more than once in ${path}. Include more of the lines around it.`
            : `\`old\` is not in ${path}.`,
        );
      }
      const newText = oldText.replace(old, () => args.new as string);
      signal.throwIfAborted();
      await writeFile(full, newText);
      return { output: `Edited ${path}.`, diff: { path: full, oldText, newText } };
    },
  },
  bash: {
    description: `Run a shell command in the workspace. It is stopped after \`timeout\` seconds (${BASH_MS / 1000} unless given).`,
    parameters: { type: 'object', properties: { command: string, timeout: number }, required: ['command'] },
    kind: 'execute',
    asks: true,
    title: (args) => String(args.command),
    run(args, { root, signal }) {
      const command = text(args, 'command');
      const ms = Math.min(Number(args.timeout) * 1000 || BASH_MS, 10 * BASH_MS);
      return new Promise((done) => {
        // Its own process group, so that stopping it also stops what it started.
        const child = spawn('sh', ['-c', command], {
          cwd: root,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        let why = '';
        const kill = (reason: string) => {
          why = reason;
          try {
            process.kill(-(child.pid as number), 'SIGKILL');
          } catch {
            // Already gone.
          }
        };
        const timer = setTimeout(() => kill(`Stopped after ${ms / 1000} seconds.`), ms);
        const stopped = () => kill('Stopped.');
        signal.addEventListener('abort', stopped);
        const keep = (data: Buffer) => {
          if (output.length <= MAX_OUTPUT) output += data;
        };
        child.stdout.on('data', keep);
        child.stderr.on('data', keep);
        const end = (code: number | null, error?: Error) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', stopped);
          const note = error?.message ?? (why || (code ? `Exit code ${code}.` : ''));
          done({
            output: [cap(output).trimEnd(), note].filter(Boolean).join('\n'),
            failed: code !== 0 || why !== '',
          });
        };
        child.on('error', (error) => end(null, error));
        child.on('close', (code) => end(code));
      });
    },
  },
  grep: {
    description:
      'Search file contents with a regular expression (ripgrep). `path` is a file or folder, `glob` narrows the files, such as `*.ts`.',
    parameters: {
      type: 'object',
      properties: { pattern: string, path: string, glob: string },
      required: ['pattern'],
    },
    kind: 'search',
    asks: false,
    title: (args) => `Search for ${String(args.pattern)}`,
    async run(args, { root, signal }) {
      const where = relative(root, await locate(root, optional(args, 'path') ?? '.')) || '.';
      const only = optional(args, 'glob');
      const rg = ['--line-number', '--no-heading', '--color=never', '--max-columns=300'];
      if (only) rg.push('--glob', only);
      rg.push('--regexp', text(args, 'pattern'), '--', where);
      return new Promise((done) => {
        execFile('rg', rg, { cwd: root, signal, maxBuffer: 2 ** 24 }, (error, stdout, stderr) => {
          // ripgrep exits with 1 when nothing matched.
          if (error && error.code !== 1)
            return done({ output: stderr.trim() || error.message, failed: true });
          done({ output: cap(stdout.trimEnd().replace(/^\.\//gm, '')) || 'No matches.' });
        });
      });
    },
  },
  skill: {
    description:
      'Load one of the skills listed in your instructions, before the task it fits. `file` reads another file of that skill, when its instructions name one.',
    parameters: { type: 'object', properties: { name: string, file: string }, required: ['name'] },
    kind: 'read',
    asks: false,
    title: (args) => `Skill ${String(args.name)}`,
    async run(args, { skills = [] }) {
      const name = text(args, 'name');
      const skill = skills.find((s) => s.name === name);
      if (!skill) throw new Error(`There is no skill named ${name}.`);
      const file = optional(args, 'file');
      if (file) return { output: cap(await load(await locate(skill.path, file))) };
      const body = (await load(join(skill.path, 'SKILL.md'))).replace(HEAD, '').trim();
      // Its scripts and other files are named from there. First, so that a long skill keeps it.
      return { output: cap(`This skill's folder is ${skill.path}.\n\n${body}`) };
    },
  },
  glob: {
    description: 'List files whose path matches a pattern such as `src/**/*.ts`, relative to `path`.',
    parameters: { type: 'object', properties: { pattern: string, path: string }, required: ['pattern'] },
    kind: 'search',
    asks: false,
    title: (args) => `Find ${String(args.pattern)}`,
    async run(args, { root }) {
      const pattern = text(args, 'pattern');
      if (pattern.startsWith('/') || pattern.split('/').includes('..')) {
        throw new Error('`pattern` must stay inside the workspace.');
      }
      const cwd = await locate(root, optional(args, 'path') ?? '.');
      const found: string[] = [];
      for await (const path of glob(pattern, { cwd, exclude: ['**/node_modules/**', '**/.git/**'] })) {
        // A link, or a pattern that expands to `..`, can lead out. What it finds there is not listed.
        const full = await locate(root, join(cwd, path)).catch(() => null);
        if (!full || !(await stat(full)).isFile()) continue;
        if (found.push(path) > MAX_FOUND) break;
      }
      const cut = found.length > MAX_FOUND;
      return {
        output:
          found.slice(0, MAX_FOUND).sort().join('\n') + (cut ? `\n… (more than ${MAX_FOUND})` : '') ||
          'No files match.',
      };
    },
  },
};
