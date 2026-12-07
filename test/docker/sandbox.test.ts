import { createServer, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';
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
const fromUnfirewalled = (ip: string) => run(['node', '-e', connectScript(ip)], { NetworkMode: sb.network });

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
  for (const v of [HOME, `${PREFIX}-home2`, `${PREFIX}-home3`, sb.loginVolume])
    await docker
      .getVolume(v)
      .remove()
      .catch(() => {});
  await docker
    .getNetwork(sb.network)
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
