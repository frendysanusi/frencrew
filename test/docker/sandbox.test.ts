import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import Docker from 'dockerode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSandboxes } from '../../src/server/sandbox.ts';

const PREFIX = `frencrew-test-${process.pid}`;
const NAME = `${PREFIX}-sb`;
const HOME = `${PREFIX}-home`;
const docker = new Docker();
const sb = createSandboxes(PREFIX, docker);

let listener: Server;
let port: number;
let gateway: string;
let peer: string;

const hostIp = Object.values(networkInterfaces())
  .flat()
  .find(
    (i) => i?.family === 'IPv4' && !i.internal && !/^(172\.(1[7-9]|2\d|3[01])|10\.255)\./.test(i.address),
  )?.address;

const connectScript = (ip: string) =>
  `require('net').connect(${port},'${ip}').on('connect',()=>{console.log('open');process.exit()}).on('error',e=>{console.log(e.code);process.exit()})`;

async function sh(cmd: string) {
  return sb.exec(NAME, ['sh', '-c', cmd]);
}

// Runs a one-off container and returns its output once it has exited.
async function run(cmd: string[], hostConfig: Docker.HostConfig) {
  const container = await docker.createContainer({
    Image: sb.image,
    Entrypoint: [],
    Cmd: cmd,
    Tty: true,
    HostConfig: hostConfig,
  });
  await container.start();
  await container.wait();
  const logs = await container.logs({ stdout: true, stderr: true });
  await container.remove({ force: true });
  return logs.toString().trim();
}

// Same network, no firewall: proves a target is reachable when the rules are absent.
const fromUnfirewalled = (ip: string, network = sb.network) =>
  run(['node', '-e', connectScript(ip)], { NetworkMode: network });

beforeAll(async () => {
  listener = createServer((s) => s.end()).listen(0, '0.0.0.0');
  await new Promise((r) => listener.once('listening', r));
  port = (listener.address() as { port: number }).port;
  await sb.create(NAME, { home: HOME });
  await sb.start(NAME);
  gateway = await sb.gateway();
  const peerContainer = await docker.createContainer({
    name: `${PREFIX}-peer`,
    Image: sb.image,
    Entrypoint: [],
    Cmd: ['node', '-e', `require('net').createServer(s=>s.end()).listen(${port})`],
    HostConfig: { NetworkMode: sb.network },
  });
  await peerContainer.start();
  peer = (await peerContainer.inspect()).NetworkSettings.Networks[sb.network]?.IPAddress ?? '';
}, 900_000);

afterAll(async () => {
  listener?.close();
  for (const c of await docker.listContainers({ all: true, filters: { name: [PREFIX] } })) {
    await docker.getContainer(c.Id).remove({ force: true });
  }
  for (const v of [
    HOME,
    `${PREFIX}-home2`,
    `${PREFIX}-home3`,
    `${PREFIX}-home4`,
    `${PREFIX}-work4`,
    `${PREFIX}-work5`,
    `${PREFIX}-work6`,
    `${PREFIX}-work7`,
    sb.loginVolume,
  ])
    await docker
      .getVolume(v)
      .remove()
      .catch(() => {});
  for (const network of [sb.network, sb.offline])
    await docker
      .getNetwork(network)
      .remove()
      .catch(() => {});
});

describe('sandbox lockdown', () => {
  it('runs every process as agent with zero capabilities, even an exec with no user', async () => {
    const check = 'id -u; grep -E "^Cap(Eff|Bnd)" /proc/self/status';
    expect((await sh(check)).output).toMatch(/^1001\nCapEff:\s+0+\nCapBnd:\s+0+\n$/);
    const raw = await docker.getContainer(NAME).exec({ Cmd: ['sh', '-c', check], AttachStdout: true });
    const stream = await raw.start({});
    let text = '';
    stream.on('data', (d: Buffer) => (text += d.toString('latin1')));
    await new Promise((r) => stream.on('end', r));
    expect(text).toContain('1001');
    expect(text).toMatch(/CapEff:\s+0+\n/);
  });

  it('cannot change the firewall', async () => {
    const result = await sh('iptables -F');
    expect(result.code).not.toBe(0);
  });

  it('keeps the root filesystem and /skills read-only, and /tmp usable', async () => {
    expect((await sh('touch /usr/x')).output).toContain('Read-only file system');
    expect((await sh('touch /skills/x')).output).toContain('Read-only file system');
    expect(
      (await sh('printf "#!/bin/sh\\necho ran" > /tmp/t && chmod +x /tmp/t && /tmp/t')).output.trim(),
    ).toBe('ran');
  });
});

describe('Open network mode', () => {
  it('reaches the internet', async () => {
    const result = await sh('curl -s -o /dev/null -w "%{http_code}" --max-time 15 https://example.com');
    expect(result.output).toBe('200');
  });

  it('blocks the gateway, the host LAN IP and other containers', async () => {
    const targets = [gateway, peer, ...(hostIp ? [hostIp] : [])];
    for (const ip of targets) {
      expect(await fromUnfirewalled(ip)).toBe('open');
      expect((await sb.exec(NAME, ['node', '-e', connectScript(ip)])).output.trim()).not.toBe('open');
    }
  });

  it("allows DNS only through Docker's resolver", async () => {
    expect((await sh('getent hosts example.com')).code).toBe(0);
    const other = await sb.exec(NAME, [
      'node',
      '-e',
      "const r=new (require('dns').Resolver)({timeout:3000,tries:1});r.setServers(['1.1.1.1']);r.resolve4('example.com',e=>console.log(e?e.code:'ok'))",
    ]);
    expect(other.output.trim()).not.toBe('ok');
  });
});

describe('Offline network mode, with a read-only workspace', () => {
  const OFF = `${PREFIX}-off`;
  const off = (cmd: string) => sb.exec(OFF, ['sh', '-c', cmd]);
  const status = (url: string, flags = '') =>
    off(`curl -s -o /dev/null -w "%{http_code}" --max-time 15 ${flags} ${url}`).then((r) => r.output);
  let offlinePeer: string;
  let offlineGateway: string;

  beforeAll(async () => {
    await sb.create(OFF, { home: `${PREFIX}-home4`, workspace: `${PREFIX}-work4` }, false, {
      offline: true,
      readOnly: true,
    });
    await sb.start(OFF);
    const peerContainer = await docker.createContainer({
      name: `${PREFIX}-offline-peer`,
      Image: sb.image,
      Entrypoint: [],
      Cmd: ['node', '-e', `require('net').createServer(s=>s.end()).listen(${port})`],
      HostConfig: { NetworkMode: sb.offline },
    });
    await peerContainer.start();
    offlinePeer = (await peerContainer.inspect()).NetworkSettings.Networks[sb.offline]?.IPAddress ?? '';
    offlineGateway = (await docker.getNetwork(sb.offline).inspect()).IPAM?.Config?.[0]?.Gateway ?? '';
  }, 120_000);

  it('reaches Claude through the proxy, and no other site', async () => {
    expect(await status('https://api.anthropic.com')).toMatch(/^[2-4]\d\d$/);
    expect(await status('https://example.com')).toBe('000');
    expect(await status('http://example.com')).not.toBe('200');
  });

  it('has no way out except the proxy', async () => {
    expect(await status('https://example.com', "--noproxy '*'")).toBe('000');
    // A neighbour on the same network and that network's gateway are reachable without the rules.
    for (const ip of [offlinePeer, offlineGateway]) {
      expect(await fromUnfirewalled(ip, sb.offline)).toBe('open');
    }
    for (const ip of [offlinePeer, offlineGateway, gateway, peer, ...(hostIp ? [hostIp] : [])]) {
      expect((await sb.exec(OFF, ['node', '-e', connectScript(ip)])).output.trim()).not.toBe('open');
    }
  });

  it('keeps the proxy up when refused connections are cut off', async () => {
    const abuse = `const net=require('net');let n=0;for(let i=0;i<200;i++){const s=net.connect(3128,'${PREFIX}-proxy',()=>{s.write('CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n');s.resetAndDestroy();});s.on('error',()=>{});s.on('close',()=>{if(++n===200)process.exit()})}`;
    await sb.exec(OFF, ['node', '-e', abuse]);
    await new Promise((r) => setTimeout(r, 500));
    expect(await status('https://api.anthropic.com')).toMatch(/^[2-4]\d\d$/);
  });

  it('cannot change its firewall or write to its workspace', async () => {
    expect((await off('iptables -F')).code).not.toBe(0);
    expect((await off('touch /workspace/x')).output).toContain('Read-only file system');
  });

  it("does not see another sandbox's files", async () => {
    await sh('echo secret > /home/agent/mine.txt');
    expect((await off('cat /home/agent/mine.txt')).code).not.toBe(0);
    const mounts = (await docker.getContainer(OFF).inspect()).Mounts.map((m) => m.Name ?? m.Destination);
    expect(mounts.sort()).toEqual(['/skills', `${PREFIX}-home4`, `${PREFIX}-work4`]);
  });
});

describe('first launches', () => {
  it('can start together, before the networks exist', async () => {
    const fresh = createSandboxes(`${PREFIX}-fresh`, docker);
    const names = [1, 2, 3].map((n) => `${PREFIX}-fresh-${n}`);
    try {
      await Promise.all(names.map((name) => fresh.create(name, { home: `${name}-home` })));
    } finally {
      for (const name of names) {
        await fresh.remove(name);
        await fresh.removeVolume(`${name}-home`).catch(() => {});
      }
      for (const network of [fresh.network, fresh.offline])
        await docker
          .getNetwork(network)
          .remove()
          .catch(() => {});
    }
  }, 60_000);
});

describe('repo seeding', () => {
  const work = `${PREFIX}-work5`;
  const inWorkspace = (script: string) =>
    run(['sh', '-c', `cd /workspace && ${script}`], {
      Binds: [`${work}:/workspace:ro`],
      NetworkMode: 'none',
    });

  it('puts the committed branch in the workspace, on a work branch, and nothing else', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'frencrew-repo-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'host@example.com');
    git('config', 'user.name', 'Host');
    writeFileSync(join(repo, 'kept.txt'), 'committed\n');
    git('add', 'kept.txt');
    git('commit', '-q', '-m', 'first');
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    writeFileSync(join(repo, 'kept.txt'), 'edited, not committed\n');
    const bundle = () =>
      spawn('git', ['-C', repo, 'bundle', 'create', '-', 'refs/heads/main'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
    const how = {
      branch: 'main',
      work: 'fc/abc123',
      name: 'Dev One',
      email: 'dev@example.com',
      format: 'sha1',
    };
    const helper = `${PREFIX}-seed`;

    await sb.seed(helper, work, bundle, how);
    expect(await inWorkspace('ls -A | sort | tr "\\n" " "; cat kept.txt')).toBe('.git kept.txt committed');
    expect(
      (
        await inWorkspace('git branch --show-current; git config user.email; git --no-pager log --format=%s')
      ).split(/\r?\n/),
    ).toEqual(['fc/abc123', 'dev@example.com', 'first']);

    // The agent's work is still there after a second seed.
    await run(['sh', '-c', 'echo mine > /workspace/new.txt'], { Binds: [`${work}:/workspace`] });
    await sb.seed(helper, work, bundle, how);
    expect(await inWorkspace('cat new.txt')).toBe('mine');
  }, 120_000);

  it('copies a repo that uses sha256', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'frencrew-repo-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main', '--object-format=sha256');
    git('-c', 'user.name=n', '-c', 'user.email=e@x', 'commit', '-q', '--allow-empty', '-m', 'first');
    const bundle = () =>
      spawn('git', ['-C', repo, 'bundle', 'create', '-', 'refs/heads/main'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
    const volume = `${PREFIX}-work6`;
    const how = { branch: 'main', work: 'fc/abc123', name: 'n', email: 'e@x', format: 'sha256' };
    await sb.seed(`${PREFIX}-seed`, volume, bundle, how);
    const said = await run(['sh', '-c', 'cd /workspace && git --no-pager log --format=%s'], {
      Binds: [`${volume}:/workspace:ro`],
      NetworkMode: 'none',
    });
    expect(said).toBe('first');
  }, 120_000);

  it('ends when its helper is removed, as Stop does', async () => {
    const helper = `${PREFIX}-seed`;
    const how = { branch: 'main', work: 'fc/abc123', name: 'n', email: 'e@x', format: 'sha1' };
    // A copy that never finishes.
    const copying = sb.seed(helper, `${PREFIX}-work7`, () => new PassThrough(), how);
    const failed = copying.then(
      () => false,
      () => true,
    );
    await new Promise((r) => setTimeout(r, 3000));
    await sb.remove(helper);
    expect(await failed).toBe(true);
    expect((await docker.listContainers({ all: true, filters: { name: [helper] } })).length).toBe(0);
  }, 120_000);
});

describe('login sync', () => {
  const home = `${PREFIX}-home2`;
  const files = '/home/agent/.claude.json /home/agent/.claude/.credentials.json /home/agent/.codex/auth.json';
  const inVolume = (volume: string, script: string) =>
    run(['sh', '-c', script], { Binds: [`${volume}:/home/agent`], NetworkMode: 'none' });

  it('copies the login into a new home, and a renewed credential back', async () => {
    const seed = files
      .split(' ')
      .map((f) => `mkdir -p "$(dirname ${f})" && echo first > ${f} && touch -d 2026-01-01 ${f}`)
      .join(' && ');
    await inVolume(sb.loginVolume, seed);
    expect(await sb.syncLogin(home)).toBe(false);
    expect((await inVolume(home, `cat ${files}`)).split(/\r?\n/)).toEqual(['first', 'first', 'first']);

    // A sandbox renews its credential and changes its own state file.
    await inVolume(
      home,
      'echo renewed > /home/agent/.claude/.credentials.json && echo mine > /home/agent/.claude.json',
    );
    expect(await sb.syncLogin(home)).toBe(true);
    expect((await inVolume(sb.loginVolume, `cat ${files}`)).split(/\r?\n/)).toEqual([
      'first',
      'renewed',
      'first',
    ]);
    expect(await sb.syncLogin(home)).toBe(false);

    // Another sandbox's stale home picks the renewed credential up.
    const stale = `${PREFIX}-home3`;
    await inVolume(stale, seed);
    expect(await sb.syncLogin(stale)).toBe(false);
    expect((await inVolume(stale, 'cat /home/agent/.claude/.credentials.json')).trim()).toBe('renewed');
  }, 60_000);
});
