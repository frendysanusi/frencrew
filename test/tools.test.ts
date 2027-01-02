import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import type { Sandboxes } from '../src/server/sandbox.ts';
import { createApp } from '../src/server/server.ts';
import {
  breakdown,
  createToolUsage,
  PRESETS,
  toolLines,
  toolOf,
  toolsIn,
  withoutTool,
  withTool,
} from '../src/server/tools.ts';
import type { ImageSize } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
// An image's layers as Docker lists them, newest first: Python, mise and Go were added.
const LAYERS = [
  { by: 'ENV PATH=/home/agent/.local/share/mise/shims', size: 0 },
  { by: '/bin/sh -c chmod 755 /usr/local/bin/entrypoint.sh', size: 3_000 },
  { by: '|4 CLAUDE_CODE=2.1.358 /bin/sh -c : part=clis && npm install -g', size: 600_000_000 },
  { by: '/bin/sh -c #(nop)  ENV PATH=/opt/tools/go/bin:/usr/local/bin', size: 0 },
  { by: '/bin/sh -c : tool=x_go_1_23 && export MISE_DATA_DIR=/opt/mise', size: 260_000_000 },
  { by: '/bin/sh -c : tool=mise && curl -fsSL -o /usr/local/bin/mise', size: 220_000_000 },
  { by: '/bin/sh -c : tool=python && apt-get update', size: 50_000_000 },
  { by: '/bin/sh -c : part=core && apt-get update', size: 120_000_000 },
  { by: '/bin/sh -c #(nop)  CMD ["node"]', size: 0 },
  { by: '/bin/sh -c groupadd --gid 1000 node', size: 150_000_000 },
  { by: '/bin/sh -c #(nop) ADD file:abc in /', size: 80_000_000 },
];
const TOTAL = LAYERS.reduce((sum, layer) => sum + layer.size, 0);
const ADDED = ['python', 'mise', 'go@1.23'];

describe('sandbox tools', () => {
  it('installs nothing that was not added, and has a place for what is', () => {
    const dockerfile = readFileSync(new URL('../sandbox/Dockerfile', import.meta.url), 'utf8');
    expect(dockerfile.match(/^# @tools$/gm)).toHaveLength(1);
    expect(dockerfile).not.toMatch(/^RUN : tool=/m);
    expect(toolLines([])).toBe('');
  });

  it('reads a tool as a preset or as something mise installs, and nothing that could be a command', () => {
    expect(toolOf('python')?.name).toBe('Python');
    expect(toolOf(' Go@1.23 ')).toMatchObject({ id: 'x_go_1_23', name: 'go@1.23', bins: ['go', 'gofmt'] });
    expect(toolOf('rust')).toMatchObject({ id: 'x_rust', bins: ['cargo', 'rustc', 'rustup', 'rustfmt'] });
    expect(toolOf('java@temurin-21.0.1+12')?.env).toEqual([
      'PATH=/opt/tools/java/bin:$PATH',
      'JAVA_HOME=/opt/tools/java',
    ]);
    expect(toolOf('zig')?.bins).toEqual(['zig']);
    for (const bad of [
      '',
      'go; rm -rf /',
      'go@$(id)',
      'go 1.23',
      '../x',
      'go@',
      '-x',
      'a'.repeat(60),
      7,
      null,
    ]) {
      expect(toolOf(bad)).toBeNull();
    }
  });

  it('writes one layer for each tool, in the order they were added', () => {
    const lines = toolLines(ADDED).split('\n');
    expect(lines.map((line) => line.slice(0, 24))).toEqual([
      'RUN : tool=python && apt',
      'RUN : tool=mise && curl ',
      'RUN : tool=x_go_1_23 && ',
      'ENV PATH=/opt/tools/go/b',
    ]);
    expect(lines[2]).toContain('mise install go@1.23');
    // Adding one more leaves the lines before it as they were, so their layers are not built again.
    expect(toolLines([...ADDED, 'jq']).startsWith(toolLines(ADDED))).toBe(true);
  });

  it('adds and removes tools, with mise where it is needed', () => {
    expect(withTool([], 'python')).toEqual(['python']);
    // mise installs the others, so it comes along, before them.
    expect(withTool(['python'], 'go@1.23')).toEqual(['python', 'mise', 'go@1.23']);
    expect(withTool(ADDED, 'rust')).toEqual([...ADDED, 'rust']);
    expect(() => withTool(ADDED, 'go@1.22')).toThrow('go is already installed');
    expect(() => withTool(ADDED, 'python')).toThrow('already installed');
    expect(() => withTool(ADDED, 'no such tool!')).toThrow('as mise knows it');
    expect(withoutTool(ADDED, 'x_go_1_23')).toEqual(['python', 'mise']);
    expect(() => withoutTool(ADDED, 'mise')).toThrow('that mise installed first');
    expect(withoutTool(['python', 'mise'], 'mise')).toEqual(['python']);
  });

  it('tells which of the added tools a command runs', () => {
    const all = [...PRESETS.map((tool) => tool.id), 'go'];
    expect(toolsIn('python3 -m pytest && jq . out.json', all)).toEqual(['python', 'jq']);
    expect(toolsIn('cd app; FOO=1 /usr/bin/make -j4 | tee log', all)).toEqual(['build']);
    expect(toolsIn('if true; then pnpm test; fi', all)).toEqual(['pnpm']);
    expect(toolsIn('echo $(uv --version)\nmise use node@22', all)).toEqual(['uv', 'mise']);
    expect(toolsIn('sudo env X=1 unzip a.zip; go build ./... && gofmt -l .', all)).toEqual(['zip', 'x_go']);
    // Named, but not run.
    expect(toolsIn('git add python.md && echo "use jq" && ls make', all)).toEqual([]);
    // A tool that was not added is not counted.
    expect(toolsIn('python3 x.py && go version', ['jq'])).toEqual([]);
  });

  it('weighs an image by part, down to the byte', () => {
    const parts = breakdown(LAYERS, ADDED);
    const of = (id: string) => parts.find((part) => part.id === id);
    expect(of('base')).toMatchObject({ size: 230_000_000, tool: false });
    expect(of('core')?.size).toBe(120_000_000);
    expect(of('clis')?.size).toBe(600_000_000);
    expect(of('other')?.size).toBe(3_000);
    expect(of('python')).toMatchObject({ size: 50_000_000, tool: true });
    expect(of('x_go_1_23')).toMatchObject({ name: 'go@1.23', size: 260_000_000, tool: true });
    // A tool that was not added has no row.
    expect(of('jq')).toBeUndefined();
    // Nothing is left out or counted twice, also when a layer is of a tool the list no longer has.
    expect(parts.reduce((sum, part) => sum + part.size, 0)).toBe(TOTAL);
    expect(breakdown(LAYERS, ['python']).reduce((sum, part) => sum + part.size, 0)).toBe(TOTAL);
  });

  it('counts uses of each tool, and keeps no command', () => {
    const { db, sqlite } = openDb(mkdtempSync(join(tmpdir(), 'frencrew-tools-')));
    const usage = createToolUsage(db, () => ADDED);
    expect(usage.read().of('python')).toEqual({ uses: 0, lastUsed: null });
    const since = usage.read().since;
    expect(since).toBeGreaterThan(Date.now() - 5000);
    usage.record('python3 secret-script.py --token abc');
    usage.record('pip install x && python -c 1 && go test ./...');
    usage.record('ls');
    expect(usage.read().of('python').uses).toBe(2);
    expect(usage.read().of('x_go_1_23').uses).toBe(1);
    expect(usage.read().of('python').lastUsed).toBeGreaterThanOrEqual(since as number);
    // A restart goes on counting, from the same day.
    expect(createToolUsage(db).read()).toMatchObject({ since });
    expect(JSON.stringify(sqlite.prepare('select * from tool_uses').all())).not.toContain('secret');
  });

  it('shows the size and the uses, and rebuilds with a tool added or taken out', async () => {
    const { db } = openDb(mkdtempSync(join(tmpdir(), 'frencrew-tools-')));
    let added = [...ADDED];
    const usage = createToolUsage(db, () => added);
    usage.record('go build');
    let ready = true;
    const sb = {
      versions: () => ({ installed: {}, previous: null }),
      imageState: () => (ready ? 'ready' : 'building'),
      tools: () => added,
      hasBrowser: () => added.includes('browser'),
      weigh: async () => (ready ? { size: TOTAL, disk: 2_000_000_000, layers: LAYERS } : null),
      setTools: async (tools: string[]) => {
        added = tools;
      },
    } as unknown as Sandboxes;
    const app = createApp(
      TOKEN,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sb,
      undefined,
      usage,
    );
    const call = (method: string, path: string, body?: unknown) =>
      app.request(`http://${HOST}/api/sandbox/tools${path}`, {
        method,
        headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const read = async () => (await (await call('GET', '')).json()) as ImageSize;
    const size = await read();
    expect(size).toMatchObject({ image: 'ready', size: TOTAL, disk: 2_000_000_000 });
    expect(size.parts.reduce((sum, part) => sum + part.size, 0)).toBe(size.size);
    expect(size.parts.find((p) => p.id === 'x_go_1_23')).toMatchObject({ uses: 1 });
    expect(size.parts.find((p) => p.id === 'python')).toMatchObject({ uses: 0, lastUsed: null });
    expect(size.parts.find((p) => p.id === 'base')).not.toHaveProperty('uses');
    // What can still be added by name: the presets that are not installed.
    expect(size.available.map((tool) => tool.id)).toEqual(['build', 'jq', 'zip', 'pnpm', 'uv', 'browser']);

    expect((await call('POST', '', { tool: 'rust@1.83' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    expect(added).toEqual([...ADDED, 'rust@1.83']);
    expect((await call('DELETE', '/python')).status).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    expect(added).toEqual(['mise', 'go@1.23', 'rust@1.83']);
    expect((await read()).available.map((tool) => tool.id)).toContain('python');
    // What cannot be done says why, and nothing is rebuilt.
    const refused = await call('DELETE', '/mise');
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain('mise installed first');
    expect((await call('POST', '', { tool: 'go; rm -rf /' })).status).toBe(400);
    expect((await call('POST', '', { tool: 'go' })).status).toBe(400);
    expect(added).toEqual(['mise', 'go@1.23', 'rust@1.83']);
    // While there is no image, there is nothing to weigh.
    ready = false;
    expect(await read()).toMatchObject({ image: 'building', size: null });
  });
});
