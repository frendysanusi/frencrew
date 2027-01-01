import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import type { Sandboxes } from '../src/server/sandbox.ts';
import { createApp } from '../src/server/server.ts';
import { breakdown, createToolUsage, TOOLS, toolsIn } from '../src/server/tools.ts';
import type { ImageSize } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
// An image's layers as Docker lists them, newest first.
const LAYERS = [
  { by: 'ENV PATH=/home/agent/.local/share/mise/shims', size: 0 },
  { by: '/bin/sh -c chmod 755 /usr/local/bin/entrypoint.sh', size: 3_000 },
  { by: '|4 CLAUDE_CODE=2.1.358 /bin/sh -c : part=clis && npm install -g', size: 600_000_000 },
  { by: '|2 TOOL_UV=1 UV=0.14.0 /bin/sh -c : tool=uv && [ "$TOOL_UV" != 1 ] || { curl', size: 40_000_000 },
  { by: '|1 TOOL_BUILD=0 /bin/sh -c : tool=build && [ "$TOOL_BUILD" != 1 ] || {', size: 0 },
  { by: '|1 TOOL_PYTHON=1 /bin/sh -c : tool=python && [ "$TOOL_PYTHON" != 1 ] || {', size: 50_000_000 },
  { by: '/bin/sh -c : part=core && apt-get update', size: 120_000_000 },
  { by: '/bin/sh -c #(nop)  CMD ["node"]', size: 0 },
  { by: '/bin/sh -c groupadd --gid 1000 node', size: 150_000_000 },
  { by: '/bin/sh -c #(nop) ADD file:abc in /', size: 80_000_000 },
];

describe('sandbox tools', () => {
  it('has a layer of its own in the Dockerfile for every tool', () => {
    const dockerfile = readFileSync(new URL('../sandbox/Dockerfile', import.meta.url), 'utf8');
    for (const { id } of TOOLS) {
      expect(dockerfile).toContain(`ARG TOOL_${id.toUpperCase()}=1`);
      expect(dockerfile).toContain(`RUN : tool=${id} && [ "$TOOL_${id.toUpperCase()}" != 1 ] ||`);
    }
    expect(dockerfile.match(/^ARG TOOL_/gm)).toHaveLength(TOOLS.length);
  });

  it('tells which tools a command runs', () => {
    expect(toolsIn('python3 -m pytest && jq . out.json')).toEqual(['python', 'jq']);
    expect(toolsIn('cd app; FOO=1 /usr/bin/make -j4 | tee log')).toEqual(['build']);
    expect(toolsIn('if true; then pnpm test; fi')).toEqual(['pnpm']);
    expect(toolsIn('echo $(uv --version)\nmise use node@22')).toEqual(['uv', 'mise']);
    expect(toolsIn('sudo env X=1 unzip a.zip')).toEqual(['zip']);
    // Named, but not run.
    expect(toolsIn('git add python.md && echo "use jq" && ls make')).toEqual([]);
    expect(toolsIn('')).toEqual([]);
  });

  it('weighs an image by part, down to the byte', () => {
    const parts = breakdown(LAYERS, ['build']);
    const of = (id: string) => parts.find((part) => part.id === id);
    expect(of('base')).toMatchObject({ size: 230_000_000, tool: false, installed: true });
    expect(of('core')?.size).toBe(120_000_000);
    expect(of('clis')?.size).toBe(600_000_000);
    expect(of('other')?.size).toBe(3_000);
    expect(of('python')).toMatchObject({ size: 50_000_000, tool: true, installed: true });
    expect(of('build')).toMatchObject({ size: 0, installed: false });
    expect(of('jq')).toMatchObject({ size: 0, installed: true });
    // Nothing is left out or counted twice.
    expect(parts.reduce((sum, part) => sum + part.size, 0)).toBe(LAYERS.reduce((sum, l) => sum + l.size, 0));
  });

  it('counts uses of each tool, and keeps no command', () => {
    const { db, sqlite } = openDb(mkdtempSync(join(tmpdir(), 'frencrew-tools-')));
    const usage = createToolUsage(db);
    expect(usage.read().of('python')).toEqual({ uses: 0, lastUsed: null });
    const since = usage.read().since;
    expect(since).toBeGreaterThan(Date.now() - 5000);
    usage.record('python3 secret-script.py --token abc');
    usage.record('pip install x && python -c 1');
    usage.record('ls');
    expect(usage.read().of('python').uses).toBe(2);
    expect(usage.read().of('python').lastUsed).toBeGreaterThanOrEqual(since as number);
    expect(usage.read().of('jq').uses).toBe(0);
    // A restart goes on counting, from the same day.
    expect(createToolUsage(db).read()).toMatchObject({ since });
    expect(JSON.stringify(sqlite.prepare('select * from tool_uses').all())).not.toContain('secret');
  });

  it('shows the size and the uses, and rebuilds without a tool that is uninstalled', async () => {
    const { db } = openDb(mkdtempSync(join(tmpdir(), 'frencrew-tools-')));
    const usage = createToolUsage(db);
    usage.record('jq . a.json');
    const without: string[] = [];
    const asked: string[] = [];
    let ready = true;
    const sb = {
      versions: () => ({ installed: {}, previous: null }),
      imageState: () => (ready ? 'ready' : 'building'),
      tools: () => ({ optional: TOOLS.map((t) => t.id), without }),
      weigh: async () => (ready ? { size: 1_040_003_000, disk: 1_400_000_000, layers: LAYERS } : null),
      setTool: async (id: string, installed: boolean) => {
        asked.push(`${id} ${installed}`);
        if (!installed) without.push(id);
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
    const size = (await (await call('GET', '')).json()) as ImageSize;
    expect(size).toMatchObject({ image: 'ready', size: 1_040_003_000, disk: 1_400_000_000 });
    expect(size.parts.reduce((sum, part) => sum + part.size, 0)).toBe(size.size);
    expect(size.parts.find((p) => p.id === 'jq')).toMatchObject({ uses: 1, installed: true });
    expect(size.parts.find((p) => p.id === 'python')).toMatchObject({ uses: 0, lastUsed: null });
    expect(size.parts.find((p) => p.id === 'base')).not.toHaveProperty('uses');

    expect((await call('POST', '/python', { installed: false })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    expect(asked).toEqual(['python false']);
    expect(
      ((await (await call('GET', '')).json()) as ImageSize).parts.find((p) => p.id === 'python'),
    ).toMatchObject({
      installed: false,
    });
    // Only a tool can be uninstalled, and only with a yes or a no.
    expect((await call('POST', '/core', { installed: false })).status).toBe(404);
    expect((await call('POST', '/jq', {})).status).toBe(404);
    // While there is no image, there is nothing to weigh.
    ready = false;
    expect((await (await call('GET', '')).json()) as ImageSize).toMatchObject({
      image: 'building',
      size: null,
    });
  });
});
