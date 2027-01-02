import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import Docker from 'dockerode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BROWSER_PORT, createSandboxes } from '../../src/server/sandbox.ts';

const PREFIX = `frencrew-browser-test-${process.pid}`;
const docker = new Docker();
const sb = createSandboxes(PREFIX, docker, join(mkdtempSync(join(tmpdir(), 'frencrew-browser-')), 'v.json'));
const KINDS = {
  local: { browser: 'local' },
  any: { browser: 'any' },
  offline: { browser: 'any', offline: true },
  off: {},
} as const;
type Kind = keyof typeof KINDS;
const nameOf = (kind: Kind) => `${PREFIX}-${kind}`;
const lanIp = Object.values(networkInterfaces())
  .flat()
  .find((i) => i?.family === 'IPv4' && !i.internal)?.address;
const lan = createServer((socket) => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nlan'));

// Opens a page in the sandbox's browser the way an agent does, and returns its text or the error.
const open = async (kind: Kind, url: string) => {
  const script = `
    const { chromium } = require('/usr/local/lib/node_modules/@playwright/mcp/node_modules/playwright-core');
    (async () => {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:${BROWSER_PORT}');
      const page = await browser.contexts()[0].newPage();
      try {
        await page.goto(${JSON.stringify(url)}, { timeout: 15000 });
        console.log((await page.textContent('body')).trim());
      } catch (error) { console.log(error.message.split('\\n')[0]); }
      await page.close();
      process.exit();
    })();`;
  return (await sb.exec(nameOf(kind), ['node', '-e', script])).output.trim();
};
const inBrowser = async (kind: Kind, cmd: string) => {
  const exec = await docker
    .getContainer(`${nameOf(kind)}-browser`)
    .exec({ Cmd: ['sh', '-c', cmd], AttachStdout: true, AttachStderr: true, Tty: true });
  const stream = await exec.start({ Tty: true });
  let output = '';
  stream.on('data', (chunk) => (output += chunk));
  await new Promise((done) => stream.on('end', done));
  return output.trim();
};

beforeAll(async () => {
  await new Promise<void>((done) => lan.listen(0, '0.0.0.0', done));
  await sb.setTools(['browser']);
  await Promise.all(
    (Object.keys(KINDS) as Kind[]).map(async (kind) => {
      await sb.create(
        nameOf(kind),
        { home: `${nameOf(kind)}-home`, workspace: `${nameOf(kind)}-work` },
        true,
        KINDS[kind],
      );
      await sb.start(nameOf(kind));
      const serve =
        "require('http').createServer((_, r) => r.end('from the sandbox')).listen(3000, '127.0.0.1')";
      await sb.exec(nameOf(kind), ['sh', '-c', `node -e "${serve}" >/dev/null 2>&1 &`]);
    }),
  );
}, 900_000);

afterAll(async () => {
  lan.close();
  await sb.removeThreadContainers();
  for (const kind of Object.keys(KINDS) as Kind[])
    for (const volume of ['home', 'work']) await sb.removeVolume(`${nameOf(kind)}-${volume}`);
  for (const network of [sb.network, sb.offline])
    await docker
      .getNetwork(network)
      .remove()
      .catch(() => {});
});

describe("a sandbox's browser", () => {
  it('opens what runs in the sandbox, and websites only where that is allowed', async () => {
    const [local, any, offline] = await Promise.all(
      (['local', 'any', 'offline'] as const).map(async (kind) => ({
        app: await open(kind, 'http://localhost:3000'),
        site: await open(kind, 'https://example.com'),
      })),
    );
    for (const found of [local, any, offline]) expect(found?.app).toBe('from the sandbox');
    expect(any?.site).toContain('documentation examples');
    expect(local?.site).toContain('ERR_');
    expect(offline?.site).toContain('ERR_');
    // The rule is the browser's alone: the agent beside it still reaches the internet.
    const agent = await sb.exec(nameOf('local'), ['curl', '-sI', '-m', '15', 'https://example.com']);
    expect(agent.code).toBe(0);
  }, 120_000);

  it('never reaches this computer or its network', async () => {
    const { port } = lan.address() as { port: number };
    const gateway = await sb.gateway();
    for (const ip of [gateway, lanIp].filter(Boolean)) {
      expect(await open('any', `http://${ip}:${port}`)).toContain('ERR_');
    }
  }, 60_000);

  it('shares neither files nor logins with the sandbox, and has no rights', async () => {
    await sb.exec(nameOf('local'), ['sh', '-c', 'echo secret > ~/login; echo code > /workspace/file']);
    expect(await inBrowser('local', 'cat /home/agent/login; ls /workspace')).not.toMatch(/secret|file$/);
    const { Mounts, HostConfig } = await docker.getContainer(`${nameOf('local')}-browser`).inspect();
    expect(Mounts).toEqual([]);
    expect(HostConfig.CapDrop).toEqual(['ALL']);
    expect(HostConfig.ReadonlyRootfs).toBe(true);
    expect(await inBrowser('local', 'id -u; grep CapEff /proc/self/status')).toMatch(/^1002\s+CapEff:\s+0+$/);
  });

  it('is the only one an agent can start, and is not there when it is off', async () => {
    expect((await sb.exec(nameOf('any'), ['chromium', '--version'])).output).toContain('Permission denied');
    await expect(docker.getContainer(`${nameOf('off')}-browser`).inspect()).rejects.toThrow(
      'no such container',
    );
  });

  it('comes back after it ends, and goes with its sandbox', async () => {
    await inBrowser('local', 'pkill -9 chromium; sleep 1');
    expect(await open('local', 'http://localhost:3000')).toBe('from the sandbox');
    await sb.remove(nameOf('local'));
    await expect(docker.getContainer(`${nameOf('local')}-browser`).inspect()).rejects.toThrow(
      'no such container',
    );
  }, 60_000);
});
