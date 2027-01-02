import { sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { ImagePart } from '../shared/types.ts';
import * as schema from './schema.ts';

const { toolUses } = schema;

// A tool the sandbox image can be built with. `run`: what installs it, as one layer of the image.
// `env`: what a sandbox's environment gets with it. `bins`: the commands that count as a use of it.
export type Tool = {
  id: string;
  name: string;
  about: string;
  bins: readonly string[];
  run: string;
  env?: readonly string[];
};

const apt = (packages: string) =>
  `apt-get update && apt-get install -y --no-install-recommends ${packages} && rm -rf /var/lib/apt/lists/*`;
const MISE = '2026.12.22';
const UV = '0.14.0';
const PLAYWRIGHT_MCP = '0.0.88';

// The tools frencrew knows how to install by name. None is installed until it is added.
export const PRESETS: readonly Tool[] = [
  {
    id: 'python',
    name: 'Python',
    about: 'python3, pip and venv',
    bins: ['python', 'python3', 'pip', 'pip3'],
    run: apt('python3 python3-pip python3-venv python-is-python3'),
  },
  {
    id: 'build',
    name: 'C toolchain',
    about: 'gcc, g++ and make. Rust and some Python and Node packages need it to build',
    bins: ['gcc', 'g++', 'cc', 'c++', 'make'],
    run: apt('build-essential'),
  },
  { id: 'jq', name: 'jq', about: 'Reads and edits JSON', bins: ['jq'], run: apt('jq') },
  {
    id: 'zip',
    name: 'zip and unzip',
    about: 'Packs and unpacks archives',
    bins: ['zip', 'unzip'],
    run: apt('unzip zip'),
  },
  {
    id: 'pnpm',
    name: 'pnpm',
    about: 'Node package manager',
    bins: ['pnpm', 'pnpx'],
    run: 'npm install -g pnpm@10 && npm cache clean --force',
  },
  {
    id: 'uv',
    name: 'uv',
    about: 'Python version and package manager',
    bins: ['uv', 'uvx'],
    run: `curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV}/uv-$(uname -m)-unknown-linux-gnu.tar.gz" | tar -xz -C /usr/local/bin --strip-components=1`,
  },
  {
    id: 'mise',
    name: 'mise',
    about: 'Version manager. Installs any other language you add, and lets an agent install one for itself',
    bins: ['mise'],
    run: `curl -fsSL -o /usr/local/bin/mise "https://github.com/jdx/mise/releases/download/v${MISE}/mise-v${MISE}-linux-$(dpkg --print-architecture | sed s/amd64/x64/)" && chmod 755 /usr/local/bin/mise`,
  },
  {
    id: 'browser',
    name: 'Browser',
    about: 'Lets agents open and check web pages',
    bins: ['browser'],
    // Only its own user can run it, so an agent's browser is always the one with the limits.
    run: `${apt('chromium fonts-liberation fonts-noto-cjk fonts-noto-color-emoji')} && npm install -g @playwright/mcp@${PLAYWRIGHT_MCP} && npm cache clean --force && useradd --uid 1002 --no-create-home browser && install -d -o browser /profile && chgrp -R browser /usr/lib/chromium && chmod 750 /usr/lib/chromium`,
  },
];

// Anything else is installed with mise, by the name mise knows it by: `go`, `rust@1.83`, `java@21`.
// The name ends up in a command of the image's build, so it is only ever these characters.
const SPEC = /^([a-z][a-z0-9-]{0,39})(@[a-z0-9][a-z0-9.+-]{0,39})?$/;
// The commands some of them bring, where those are not the tool's own name.
const BINS: Record<string, string[]> = {
  go: ['go', 'gofmt'],
  rust: ['cargo', 'rustc', 'rustup', 'rustfmt'],
  java: ['java', 'javac', 'jar'],
  node: ['node', 'npm', 'npx'],
  python: ['python', 'python3', 'pip', 'pip3'],
  ruby: ['ruby', 'gem', 'bundle', 'irb'],
  bun: ['bun', 'bunx'],
  maven: ['mvn'],
  elixir: ['elixir', 'mix', 'iex'],
  erlang: ['erl', 'erlc'],
  dotnet: ['dotnet'],
  kotlin: ['kotlin', 'kotlinc'],
};
// Under /opt, which a sandbox can read and not change. Rust keeps its files where rustup puts them.
const MISE_ENV =
  'export MISE_DATA_DIR=/opt/mise MISE_CACHE_DIR=/tmp/mise-cache MISE_CONFIG_DIR=/tmp/mise-config RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo MISE_YES=1';

// The tool an id or a typed name stands for: a preset, or something mise installs. Null when it
// is neither. The id of a mise tool is its name and version, as a word.
export function toolOf(given: unknown): Tool | null {
  const typed = typeof given === 'string' ? given.trim().toLowerCase() : '';
  const preset = PRESETS.find((tool) => tool.id === typed);
  if (preset) return preset;
  const [, name, version = ''] = SPEC.exec(typed) ?? [];
  if (!name) return null;
  const spec = `${name}${version}`;
  const home = `/opt/tools/${name}`;
  return {
    id: `x_${spec.replace(/[^a-z0-9]/g, '_')}`,
    name: spec,
    about: 'Installed with mise',
    bins: BINS[name] ?? [name],
    // Its commands are put at one fixed place, so they are found without mise.
    run: `${MISE_ENV} && mise install ${spec} && root=$(mise where ${spec}) && { [ -d "$root/bin" ] || root=$(ls -d /opt/rustup/toolchains/* | head -1); } && mkdir -p /opt/tools && ln -sfn "$root" ${home} && [ -d ${home}/bin ] && rm -rf /tmp/mise-cache /tmp/mise-config /opt/rustup/toolchains/*/share/doc && chmod -R a+rX /opt`,
    env: [`PATH=${home}/bin:$PATH`, ...(name === 'java' ? [`JAVA_HOME=${home}`] : [])],
  };
}

// The name a mise tool goes by, without its version: there is one of each in an image.
const family = (tool: Tool) => (tool.id.startsWith('x_') ? tool.name.split('@')[0] : tool.id);

// The list of added tools with one more, as what was typed for each. Throws what is wrong with it.
export function withTool(added: string[], given: unknown): string[] {
  const tool = toolOf(given);
  if (!tool) throw new Error('Type the name of a tool as mise knows it, like go, rust@1.83 or java@21.');
  const have = added.map((id) => toolOf(id)).filter((t) => t !== null);
  if (have.some((other) => family(other) === family(tool))) {
    throw new Error(`${family(tool)} is already installed. Uninstall it first to install another version.`);
  }
  const key = tool.id.startsWith('x_') ? tool.name : tool.id;
  // mise installs the others, so it comes with the first of them, and before them.
  const needsMise = tool.id.startsWith('x_') && !added.includes('mise');
  return [...added, ...(needsMise ? ['mise'] : []), key];
}

// The list without a tool, by its id. Throws when another tool needs it.
export function withoutTool(added: string[], id: string): string[] {
  const left = added.filter((key) => toolOf(key)?.id !== id);
  if (id === 'mise' && left.some((key) => toolOf(key)?.id.startsWith('x_'))) {
    throw new Error('Uninstall the tools that mise installed first.');
  }
  return left;
}

// The Dockerfile lines that install the tools, one layer each, in the order they were added:
// adding one leaves the layers before it as they are. `: tool=<id>` names a layer.
export function toolLines(added: string[]): string {
  return added
    .map((key) => toolOf(key))
    .filter((tool) => tool !== null)
    .flatMap((tool) => [
      `RUN : tool=${tool.id} && ${tool.run}`,
      ...(tool.env ?? []).map((env) => `ENV ${env}`),
    ])
    .join('\n');
}

// The rest of the image, which every sandbox needs.
const PARTS = [
  { id: 'base', name: 'Base system', about: 'Debian with Node.js and npm' },
  { id: 'core', name: 'Core tools', about: 'git, GitHub CLI, ripgrep, curl, tmux and the firewall' },
  { id: 'clis', name: 'Claude Code and Codex', about: 'The two CLIs and their adapters' },
  { id: 'other', name: 'Other', about: "frencrew's own scripts and the agent's account" },
] as const;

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

// The tools, among those added, that a shell command runs: the first word of each of its
// commands, whatever folder it is called from. A tool named only as an argument is not a use of it.
export function toolsIn(command: string, added: string[]): string[] {
  const bins = new Map<string, string>();
  for (const key of added) {
    const tool = toolOf(key);
    for (const bin of tool?.bins ?? []) bins.set(bin, tool?.id as string);
  }
  const found = new Set<string>();
  for (const part of command.split(/&&|\|\||[;|\n&(){}`]|\$\(/)) {
    const words = part.trim().split(/\s+/);
    while (words[0] && (BEFORE.has(words[0]) || /^\w+=/.test(words[0]))) words.shift();
    const tool = bins.get((words[0] ?? '').replace(/^.*\//, ''));
    if (tool) found.add(tool);
  }
  return [...found];
}

// What each part of an image weighs, from its layers as Docker lists them, newest first. A layer
// is a tool's or a part's when the command that made it says so. What stands below the first
// named layer is the base system.
export function breakdown(layers: { by: string; size: number }[], added: string[]): ImagePart[] {
  const sizes = new Map<string, number>();
  const oldest = [...layers].reverse();
  const first = oldest.findIndex((layer) => /: (part|tool)=\w+/.test(layer.by));
  oldest.forEach((layer, at) => {
    const [, named] = /: (?:part|tool)=(\w+)/.exec(layer.by) ?? [];
    const id = named ?? (first < 0 || at < first ? 'base' : 'other');
    sizes.set(id, (sizes.get(id) ?? 0) + layer.size);
  });
  const tools = added.map((key) => toolOf(key)).filter((tool) => tool !== null);
  const known = new Set<string>([...PARTS.map((p) => p.id), ...tools.map((t) => t.id)]);
  // A layer of a tool that is no longer in the list still weighs what it weighs.
  let stray = 0;
  for (const [id, size] of sizes) if (!known.has(id)) stray += size;
  const part = (p: { id: string; name: string; about: string }, tool: boolean): ImagePart => ({
    id: p.id,
    name: p.name,
    about: p.about,
    size: (sizes.get(p.id) ?? 0) + (p.id === 'other' ? stray : 0),
    tool,
  });
  return [...PARTS.map((p) => part(p, false)), ...tools.map((t) => part(t, true))];
}

// Counts how often agents run each tool. Only the tool's id and a time are kept, never the command.
export function createToolUsage(db: BetterSQLite3Database<typeof schema>, added: () => string[] = () => []) {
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
    for (const tool of toolsIn(command, added())) bump(tool, 1);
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
