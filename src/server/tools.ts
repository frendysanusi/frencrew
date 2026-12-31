import { sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { ImagePart } from '../shared/types.ts';
import * as schema from './schema.ts';

const { toolUses } = schema;

// The tools the sandbox image can be built without. `id` is the one in the Dockerfile's
// `ARG TOOL_<ID>` and `: tool=<id>`. `bins`: the commands that count as a use of it.
export const TOOLS = [
  {
    id: 'python',
    name: 'Python',
    about: 'python3, pip and venv',
    bins: ['python', 'python3', 'pip', 'pip3'],
  },
  { id: 'build', name: 'C toolchain', about: 'gcc, g++ and make', bins: ['gcc', 'g++', 'cc', 'c++', 'make'] },
  { id: 'jq', name: 'jq', about: 'Reads and edits JSON', bins: ['jq'] },
  { id: 'zip', name: 'zip and unzip', about: 'Packs and unpacks archives', bins: ['zip', 'unzip'] },
  { id: 'pnpm', name: 'pnpm', about: 'Node package manager', bins: ['pnpm', 'pnpx'] },
  {
    id: 'mise',
    name: 'mise',
    about: 'Version manager: installs the Node, Python, Go or Java version a project asks for',
    bins: ['mise'],
  },
  { id: 'uv', name: 'uv', about: 'Python version and package manager', bins: ['uv', 'uvx'] },
] as const;

// The rest of the image, which every sandbox needs.
const PARTS = [
  { id: 'base', name: 'Base system', about: 'Debian with Node.js and npm' },
  { id: 'core', name: 'Core tools', about: 'git, GitHub CLI, ripgrep, curl, tmux and the firewall' },
  { id: 'clis', name: 'Claude Code and Codex', about: 'The two CLIs and their adapters' },
  { id: 'other', name: 'Other', about: "frencrew's own scripts and the agent's account" },
] as const;

const BIN = new Map<string, string>(TOOLS.flatMap((tool) => tool.bins.map((bin) => [bin, tool.id])));
// Words that stand before the command they run.
const BEFORE = new Set([
  'sudo',
  'env',
  'time',
  'exec',
  'command',
  'nohup',
  'xargs',
  'then',
  'do',
  'else',
  '!',
]);

// The tools a shell command runs: the first word of each of its commands, whatever folder it is
// called from. A tool named only as an argument or inside a string is not a use of it.
export function toolsIn(command: string): string[] {
  const found = new Set<string>();
  for (const part of command.split(/&&|\|\||[;|\n&(){}`]|\$\(/)) {
    const words = part.trim().split(/\s+/);
    while (words[0] && (BEFORE.has(words[0]) || /^\w+=/.test(words[0]))) words.shift();
    const tool = BIN.get((words[0] ?? '').replace(/^.*\//, ''));
    if (tool) found.add(tool);
  }
  return [...found];
}

// What each part of an image weighs, from its layers as Docker lists them, newest first. A layer
// is a tool's or a part's when the command that made it says so. What stands below the first
// named layer is the base system. `without`: the tools that were left out.
export function breakdown(layers: { by: string; size: number }[], without: string[]): ImagePart[] {
  const sizes = new Map<string, number>();
  const oldest = [...layers].reverse();
  const first = oldest.findIndex((layer) => /: (part|tool)=\w+/.test(layer.by));
  oldest.forEach((layer, at) => {
    const [, named] = /: (?:part|tool)=(\w+)/.exec(layer.by) ?? [];
    const id = named ?? (first < 0 || at < first ? 'base' : 'other');
    sizes.set(id, (sizes.get(id) ?? 0) + layer.size);
  });
  const part = (p: { id: string; name: string; about: string }, tool: boolean): ImagePart => ({
    id: p.id,
    name: p.name,
    about: p.about,
    size: sizes.get(p.id) ?? 0,
    tool,
    installed: !without.includes(p.id),
  });
  return [...PARTS.map((p) => part(p, false)), ...TOOLS.map((t) => part(t, true))];
}

// Counts how often agents run each tool. Only the tool's name and a time are kept, never the command.
export function createToolUsage(db: BetterSQLite3Database<typeof schema>) {
  const bump = (tool: string, by: number) =>
    db
      .insert(toolUses)
      .values({ tool, count: by, lastUsed: new Date() })
      .onConflictDoUpdate({
        target: toolUses.tool,
        set: by
          ? { count: sql`${toolUses.count} + ${by}`, lastUsed: new Date() }
          : { count: sql`${toolUses.count}` },
      })
      .run();
  // The day the counting began.
  bump('', 0);

  function record(command: string) {
    for (const tool of toolsIn(command)) bump(tool, 1);
  }

  function read() {
    const rows = db.select().from(toolUses).all();
    const uses = new Map(
      rows.map((row) => [row.tool, { uses: row.count, lastUsed: row.lastUsed?.getTime() ?? null }]),
    );
    return {
      since: uses.get('')?.lastUsed ?? null,
      of: (tool: string) => uses.get(tool) ?? { uses: 0, lastUsed: null },
    };
  }

  return { record, read };
}

export type ToolUsage = ReturnType<typeof createToolUsage>;
