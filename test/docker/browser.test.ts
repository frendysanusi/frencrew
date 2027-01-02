import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import Docker from 'dockerode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BROWSER_PORT, createSandboxes } from '../../src/server/sandbox.ts';
import type { BrowserPage } from '../../src/shared/types.ts';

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
const open = async (kind: Kind, url: string, linger = 0) => {
  const script = `
    const { chromium } = require('/usr/local/lib/node_modules/@playwright/mcp/node_modules/playwright-core');
    (async () => {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:${BROWSER_PORT}');
      const page = await browser.contexts()[0].newPage();
      try {
        await page.goto(${JSON.stringify(url)}, { timeout: 15000 });
        console.log((await page.textContent('body')).trim());
      } catch (error) { console.log(error.message.split('\\n')[0]); }
      await new Promise((done) => setTimeout(done, ${linger}));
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

const start = async (kind: Kind) => {
  await sb.create(
    nameOf(kind),
    { home: `${nameOf(kind)}-home`, workspace: `${nameOf(kind)}-work` },
    true,
    KINDS[kind],
  );
  await sb.start(nameOf(kind));
  const serve = "require('http').createServer((_, r) => r.end('from the sandbox')).listen(3000, '127.0.0.1')";
  await sb.exec(nameOf(kind), ['sh', '-c', `node -e "${serve}" >/dev/null 2>&1 &`]);
};

beforeAll(async () => {
  await new Promise<void>((done) => lan.listen(0, '0.0.0.0', done));
  await sb.setTools(['browser']);
  await Promise.all((Object.keys(KINDS) as Kind[]).map(start));
}, 900_000);

afterAll(async () => {
  lan.close();
  await sb.removeThreadContainers();
  for (const kind of Object.keys(KINDS) as Kind[])
    for (const volume of ['home', 'work', 'browser']) await sb.removeVolume(`${nameOf(kind)}-${volume}`);
  for (const network of [sb.network, sb.offline])
    await docker
      .getNetwork(network)
      .remove()
      .catch(() => {});
});

describe("a sandbox's browser", () => {
  it('opens nothing of its own', async () => {
    const pages = await inBrowser(
      'any',
      'curl -s --retry 3 http://127.0.0.1:9222/json; sleep 1; curl -s http://127.0.0.1:9222/json',
    );
    expect([...pages.matchAll(/"url": "(https?:[^"]*)"/g)].map((m) => m[1])).toEqual([]);
    expect(pages).toContain('"url": "about:blank"');
  });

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
    // Only what it remembers itself.
    expect(Mounts.map((mount) => mount.Name)).toEqual([`${nameOf('local')}-browser`]);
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

  it('is shown live to the user, who can use it, and keeps what it remembers', async () => {
    const serve = `require('http').createServer((q, r) => {
      if (q.url === '/in') r.setHeader('set-cookie', 'who=me; max-age=9999');
      r.setHeader('content-type', 'text/html');
      if (q.url === '/ask') return r.end('<script>location.hash = prompt("Who?", "nobody")</script>');
      r.end('<input autofocus oninput="location.hash = this.value"><script>location.hash = document.cookie || 1</script>');
    }).listen(3001, '127.0.0.1')`;
    const again = async () => {
      await sb.exec(nameOf('any'), ['sh', '-c', `node -e "$0" >/dev/null 2>&1 &`, serve]);
      const view = await sb.viewBrowser(nameOf('any'));
      let rest = Buffer.alloc(0);
      let pictures = 0;
      let page: BrowserPage = { url: '' };
      const act = (action: object) => view.stdin.write(`${JSON.stringify(action)}\n`);
      view.output.on('data', (chunk: Buffer) => {
        rest = Buffer.concat([rest, chunk]);
        while (rest.length >= 5 && rest.length >= 5 + rest.readUInt32BE(0)) {
          const body = rest.subarray(5, 5 + rest.readUInt32BE(0));
          if (rest[4] === 1) {
            expect(body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
            pictures++;
            act({ do: 'drawn' });
          } else page = JSON.parse(body.toString());
          rest = Buffer.from(rest.subarray(5 + body.length));
        }
      });
      return { act, page: () => page, pictures: () => pictures, leave: () => view.stdin.end(), view };
    };
    const until = async (what: () => boolean) => {
      for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 100));
      expect(what()).toBe(true);
    };
    const first = await again();
    await until(() => first.pictures() > 0);
    first.act({ do: 'go', url: 'localhost:3001/in' });
    await until(() => first.page().url === 'http://localhost:3001/in#who=me');
    first.act({ do: 'mouse', what: 'down', x: 30, y: 18, button: 0, clicks: 1 });
    first.act({ do: 'mouse', what: 'up', x: 30, y: 18, button: 0, clicks: 1 });
    first.act({ do: 'text', text: 'héllo' });
    first.act({ do: 'text', text: '!' });
    await until(() => decodeURI(first.page().url).endsWith('#héllo!'));
    await until(() => first.pictures() > 1);
    // The agent opens a page in another tab, and the view goes there and back with it.
    await Promise.all([
      open('any', 'http://localhost:3000/agent', 1500),
      until(() => first.page().url === 'http://localhost:3000/agent'),
    ]);
    await until(() => first.page().url.startsWith('http://localhost:3001/'));

    // Text is selected by dragging over it, and a question of the page can be answered.
    first.act({ do: 'mouse', what: 'down', x: 130, y: 18, button: 0, clicks: 1 });
    for (const x of [90, 50, 9]) first.act({ do: 'mouse', what: 'move', x, y: 18, button: 0 });
    first.act({ do: 'mouse', what: 'up', x: 9, y: 18, button: 0, clicks: 1 });
    first.act({ do: 'text', text: 'z' });
    await until(() => first.page().url.endsWith('#z'));
    first.act({ do: 'go', url: 'localhost:3001/ask' });
    await until(() => first.page().dialog?.text === 'nobody');
    first.act({ do: 'dialog', accept: true, text: 'me' });
    await until(() => first.page().url.endsWith('/ask#me'));

    // The agent changes between two tabs that both stay open, with tools that call each visible.
    const tabs = sb.exec(nameOf('any'), [
      'node',
      '-e',
      `
      const { chromium } = require('/usr/local/lib/node_modules/@playwright/mcp/node_modules/playwright-core');
      (async () => {
        const browser = await chromium.connectOverCDP('http://127.0.0.1:${BROWSER_PORT}');
        const [one, two] = [await browser.contexts()[0].newPage(), await browser.contexts()[0].newPage()];
        await one.goto('http://localhost:3000/one');
        await two.goto('http://localhost:3000/two');
        for (const page of [one, two, one]) {
          await page.bringToFront();
          await new Promise((done) => setTimeout(done, 2500));
        }
        await one.close();
        await two.close();
        process.exit();
      })();`,
    ]);
    for (const name of ['one', 'two', 'one']) {
      await until(() => first.page().url === `http://localhost:3000/${name}`);
    }
    await tabs;
    first.leave();
    expect(await first.view.exited).toBe(0);
    // Looking again changes nothing of which tab is in front.
    const other = await again();
    await until(() => other.page().url.startsWith('http://localhost:3001/'));
    // A question that was open before is not told again, but the page can be loaded again.
    other.act({ do: 'go', url: 'localhost:3001/ask' });
    await until(() => !!other.page().dialog);
    other.leave();
    await other.view.exited;
    const late = await again();
    await until(() => !!late.page().stuck);
    late.act({ do: 'reload' });
    await until(() => !!late.page().dialog);
    late.act({ do: 'dialog', accept: true, text: 'late' });
    await until(() => late.page().url.endsWith('/ask#late') && !late.page().stuck);
    late.act({ do: 'go', url: 'localhost:3001/in' });
    await until(() => late.page().url.endsWith('/in#who=me'));
    late.leave();

    await sb.remove(nameOf('any'));
    await start('any');
    const second = await again();
    await until(() => second.pictures() > 0);
    second.act({ do: 'go', url: 'localhost:3001/' });
    await until(() => second.page().url === 'http://localhost:3001/#who=me');
    second.leave();
  }, 120_000);

  it('comes back after it ends, and goes with its sandbox', async () => {
    await inBrowser('local', 'pkill -9 chromium; sleep 1');
    expect(await open('local', 'http://localhost:3000')).toBe('from the sandbox');
    await sb.remove(nameOf('local'));
    await expect(docker.getContainer(`${nameOf('local')}-browser`).inspect()).rejects.toThrow(
      'no such container',
    );
  }, 60_000);
});
