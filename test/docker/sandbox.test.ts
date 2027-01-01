import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import Docker from 'dockerode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDiff } from '../../src/server/diff.ts';
import { createSandboxes, SKILLS_DIR } from '../../src/server/sandbox.ts';
import { createShared } from '../../src/server/shared.ts';
import type { Thread } from '../../src/shared/types.ts';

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
    `${PREFIX}-home5`,
    `${PREFIX}-home6`,
    `${PREFIX}-home7`,
    `${PREFIX}-home8`,
    `${PREFIX}-work4`,
    `${PREFIX}-work5`,
    `${PREFIX}-work6`,
    `${PREFIX}-work7`,
    `${PREFIX}-work8`,
    `${PREFIX}-work9`,
    `${PREFIX}-work10`,
    `${PREFIX}-work11`,
    `${PREFIX}-work12`,
    `${PREFIX}-work13`,
    `${PREFIX}-work14`,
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

describe("the user's own skills", () => {
  it('gives a sandbox only the skills chosen for it, read-only, and drops the ones taken away', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'frencrew-skills-'));
    for (const name of ['personal', 'company']) {
      mkdirSync(join(folder, name));
      writeFileSync(join(folder, name, 'SKILL.md'), `---\nname: ${name}\ndescription: x\n---\n`);
    }
    writeFileSync(join(folder, 'secret.txt'), 'not a skill');
    const name = `${PREFIX}-skills`;
    const home = `${PREFIX}-home6`;
    const skill = (which: string) => ({ name: which, path: join(folder, which) });
    const start = async (skills: { name: string; path: string }[]) => {
      await sb.remove(name);
      await sb.create(name, { home }, false, {}, skills);
      await sb.start(name);
    };
    const look = async (cmd: string) => (await sb.exec(name, ['sh', '-c', cmd])).output.trim();
    // Every sandbox also has frencrew's own skills.
    const own = readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const listed = (...mine: string[]) => [...mine, ...own].sort().join('\n');

    await start([skill('personal'), skill('company')]);
    for (const cli of ['.claude', '.codex']) {
      expect(await look(`ls ~/${cli}/skills`)).toBe(listed('company', 'personal'));
    }
    expect(await look('cat ~/.claude/skills/company/SKILL.md')).toContain('name: company');
    expect(await look('touch /skills-user/company/x 2>&1')).toContain('Read-only file system');
    // Only the skills, not the folder they are in.
    expect(await look('ls /skills-user')).toBe('company\npersonal');
    expect(await look('find / -name secret.txt 2>/dev/null')).toBe('');

    // The same conversation later, when one skill no longer applies to it. A link of the agent's
    // own, to somewhere that is not there right now, is left alone.
    await look('ln -s /workspace/not-yet ~/.claude/skills/own');
    await start([skill('personal')]);
    expect(await look('ls ~/.claude/skills; ls ~/.codex/skills')).toBe(
      `${listed('own', 'personal')}\n${listed('personal')}`,
    );

    // A skill whose folder is gone makes no folder on this computer, and stops the start.
    await sb.remove(name);
    const gone = join(folder, 'gone');
    await expect(sb.create(name, { home }, false, {}, [{ name: 'gone', path: gone }])).rejects.toThrow();
    expect(existsSync(gone)).toBe(false);
    await sb.remove(name);
  }, 120_000);
});

describe("a project's transcripts", () => {
  it('shows a sandbox the conversations of its own project, which it can read and not change', async () => {
    const shared = createShared(join(mkdtempSync(join(tmpdir(), 'frencrew-shared-')), 'shared'));
    const thread = (id: string, title: string) =>
      ({ id, title, harness: 'claude', model: 'opus', status: 'done', branch: null, updatedAt: 0 }) as Thread;
    shared.write('mine', thread('1a2b3c4d', 'First'), [{ id: 'u1', kind: 'user', text: 'We use Postgres.' }]);
    shared.write('theirs', thread('5e6f7a8b', 'Secret'), [{ id: 'u1', kind: 'user', text: 'not for you' }]);
    const name = `${PREFIX}-shared`;
    await sb.remove(name);
    await sb.create(name, { home: `${PREFIX}-home8` }, false, {}, [], shared.folder('mine'));
    await sb.start(name);
    const look = async (cmd: string) => (await sb.exec(name, ['sh', '-c', cmd])).output.trim();

    // The sandbox is another user than the one who owns the files.
    expect(await look('ls /conversations')).toBe('first-1a2b3c4d.md');
    expect(await look('cat /conversations/first-1a2b3c4d.md')).toContain('We use Postgres.');
    expect(await look('touch /conversations/x 2>&1')).toContain('Read-only file system');
    expect(await look('rm /conversations/first-1a2b3c4d.md 2>&1')).toContain('Read-only file system');
    // Only its project's folder, not the one beside it.
    expect(await look('find / -name "secret-*.md" 2>/dev/null')).toBe('');
    // What is written while it runs shows up, a whole file at a time.
    shared.write('mine', thread('1a2b3c4d', 'First'), [{ id: 'u1', kind: 'user', text: 'Now MySQL.' }]);
    expect(await look('cat /conversations/first-1a2b3c4d.md')).toContain('Now MySQL.');
    await sb.remove(name);
  }, 120_000);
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

  it('has the core tools and the room an agent has on a developer machine', async () => {
    // What every sandbox has. Languages and other tools are added in Settings, one layer each.
    const tools = 'git node npm yarn rg curl gh';
    const { output } = await sh(`for t in ${tools}; do command -v $t >/dev/null || echo "missing $t"; done`);
    expect(output.trim()).toBe('');
    // More processes at once than a test runner starts, which the old limit of 256 refused.
    expect((await sh('for i in $(seq 1 400); do sleep 2 & done; wait; echo all')).output.trim()).toBe('all');
    const { HostConfig } = await docker.getContainer(NAME).inspect();
    expect(HostConfig.Memory).toBeGreaterThanOrEqual(2 * 2 ** 30);
    expect(HostConfig.NanoCpus).toBeGreaterThanOrEqual(2e9);
    expect(HostConfig.PidsLimit).toBe(4096);
  }, 120_000);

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

    const first = git('rev-parse', 'main').trim();
    expect(await sb.seed(helper, work, bundle, how)).toBe(first);
    expect(await inWorkspace('ls -A | sort | tr "\\n" " "; cat kept.txt')).toBe('.git kept.txt committed');
    expect(
      (
        await inWorkspace(
          'git branch --show-current; git config user.email; git --no-pager log --format=%s; git check-ignore attachments/x',
        )
      ).split(/\r?\n/),
    ).toEqual(['fc/abc123', 'dev@example.com', 'first', 'attachments/x']);

    // The agent's work is still there after a second seed.
    await run(['sh', '-c', 'echo mine > /workspace/new.txt'], { Binds: [`${work}:/workspace`] });
    // The branch has moved on in the repo since. The workspace, and the commit it started from, have not.
    git('commit', '-q', '-am', 'later');
    expect(await sb.seed(helper, work, bundle, how)).toBe(first);
    expect(await inWorkspace('cat new.txt')).toBe('mine');
  }, 120_000);

  it('brings a workspace up to date with its branch, and moves it only while it is untouched', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'frencrew-repo-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'host@example.com');
    git('config', 'user.name', 'Host');
    const commit = (file: string, text: string) => {
      writeFileSync(join(repo, file), text);
      git('add', file);
      git('commit', '-q', '-m', `${file} ${text.trim()}`);
      return git('rev-parse', 'main').trim();
    };
    const since = (have?: string) => () =>
      spawn('git', ['-C', repo, 'bundle', 'create', '-', 'refs/heads/main', ...(have ? [`^${have}`] : [])], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
    const volume = `${PREFIX}-work9`;
    const inside = (script: string, mode = '') =>
      run(['sh', '-c', `cd /workspace && ${script}`], {
        Binds: [`${volume}:/workspace${mode}`],
        NetworkMode: 'none',
      });
    const helper = `${PREFIX}-sync`;
    const how = {
      branch: 'main',
      work: 'fc/abc123',
      name: 'Dev One',
      email: 'dev@example.com',
      format: 'sha1',
    };
    const first = commit('a.txt', 'one\n');
    await sb.seed(`${PREFIX}-seed`, volume, since(), how);
    // A hook the agent left must not run when the copy is brought up to date.
    await inside(
      'for h in post-merge reference-transaction post-checkout; do printf "#!/bin/sh\ntouch /workspace/HOOK_RAN\n" > .git/hooks/$h; chmod +x .git/hooks/$h; done',
    );

    // Untouched: the files and the work branch move along.
    const second = commit('a.txt', 'two\n');
    expect(await sb.sync(helper, volume, since(first), { branch: 'main', prev: first })).toBe('forwarded');
    expect(
      (await inside('cat a.txt; git rev-parse HEAD origin/main; git branch --show-current', ':ro')).split(
        /\r?\n/,
      ),
    ).toEqual(['two', second, second, 'fc/abc123']);

    // With work of the agent's, even uncommitted: only the note of where the branch is moves.
    await inside('echo mine > mine.txt');
    const third = commit('b.txt', 'three\n');
    expect(await sb.sync(helper, volume, since(second), { branch: 'main', prev: second })).toBe('adopted');
    expect(
      (await inside('ls | sort | tr "\\n" " "; echo; git rev-parse HEAD origin/main', ':ro')).split(/\r?\n/),
    ).toEqual(['a.txt mine.txt ', second, third]);
    // The changes are measured from where the work stands: the new commit only once it builds on it.
    const paths = async (base: string, next: string) =>
      parseDiff((await sb.diff(volume, base, 'main', 100_000, next)).output).files.map((f) => f.path);
    expect(await paths(second, third)).toEqual(['mine.txt']);
    await inside(
      'git() { command git -c core.hooksPath=/dev/null "$@"; }; git add mine.txt && git commit -q -m mine && git merge -q --no-edit origin/main',
    );
    expect(await paths(second, third)).toEqual(['mine.txt']);
    expect(await paths(second, '')).toEqual(['b.txt', 'mine.txt']);

    // A branch that was rewritten is taken as it is, and the work stays where it was.
    git('checkout', '-q', '--orphan', 'fresh');
    commit('c.txt', 'new\n');
    git('branch', '-f', 'main', 'fresh');
    const rewritten = git('rev-parse', 'main').trim();
    expect(await sb.sync(helper, volume, since(), { branch: 'main', prev: third })).toBe('adopted');
    expect(
      (await inside('git rev-parse origin/main; ls | sort | tr "\\n" " "', ':ro')).split(/\r?\n/),
    ).toEqual([rewritten, 'a.txt b.txt mine.txt']);
    expect(await inside('ls HOOK_RAN 2>/dev/null | wc -l', ':ro')).toBe('0');
  }, 180_000);

  it('clones several repos into one workspace, each at its place, and reads each on its own', async () => {
    const make = (file: string) => {
      const repo = mkdtempSync(join(tmpdir(), 'frencrew-repo-'));
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'host@example.com');
      git('config', 'user.name', 'Host');
      const commit = (text: string) => {
        writeFileSync(join(repo, file), text);
        git('add', file);
        git('commit', '-q', '-m', text.trim());
        return git('rev-parse', 'main').trim();
      };
      const since = (have?: string) => () =>
        spawn(
          'git',
          ['-C', repo, 'bundle', 'create', '-', 'refs/heads/main', ...(have ? [`^${have}`] : [])],
          {
            stdio: ['ignore', 'pipe', 'ignore'],
          },
        ).stdout;
      return { git, commit, since, base: commit('one\n') };
    };
    const api = make('api.txt');
    const web = make('web.txt');
    const volume = `${PREFIX}-work10`;
    const inside = (script: string, mode = '') =>
      run(['sh', '-c', `cd /workspace && ${script}`], {
        Binds: [`${volume}:/workspace${mode}`],
        NetworkMode: 'none',
      });
    const how = {
      branch: 'main',
      work: 'fc/abc123',
      name: 'Dev One',
      email: 'dev@example.com',
      format: 'sha1',
    };
    expect(await sb.seed(`${PREFIX}-seed`, volume, api.since(), { ...how, dir: 'api' })).toBe(api.base);
    expect(await sb.seed(`${PREFIX}-seed`, volume, web.since(), { ...how, dir: 'web/app' })).toBe(web.base);
    expect(
      (
        await inside(
          'ls -A | tr "\\n" " "; echo; cat api/api.txt web/app/web.txt; git -C web/app branch --show-current',
          ':ro',
        )
      ).split(/\r?\n/),
    ).toEqual(['api web ', 'one', 'one', 'fc/abc123']);

    // The agent changes one file in each, and a file that is in neither.
    await inside('echo two > api/api.txt && echo new > web/app/new.txt && echo loose > notes.txt');
    const paths = async (dir: string, base: string) =>
      parseDiff((await sb.diff(volume, base, 'main', 100_000, null, dir)).output).files.map((f) => f.path);
    expect(await paths('api', api.base)).toEqual(['api.txt']);
    expect(await paths('web/app', web.base)).toEqual(['new.txt']);
    expect(await sb.commits(volume, api.base, 'main', null, 'api')).toEqual([]);

    // Each repo's changes are packed on that repo's own commit.
    const out = join(mkdtempSync(join(tmpdir(), 'frencrew-out-')), 'web.bundle');
    const who = { name: 'Dev One', email: 'dev@example.com', message: 'Add new' };
    expect(await sb.pack(volume, web.base, 'main', who, out, 10 ** 6, null, 'web/app')).toMatchObject({
      status: 0,
    });
    const [made] = web.git('bundle', 'list-heads', out).trim().split(' ');
    web.git('fetch', '-q', '--no-write-fetch-head', out, 'refs/heads/out');
    expect(web.git('rev-list', '--parents', '-n', '1', made as string).trim()).toBe(`${made} ${web.base}`);
    expect(web.git('show', '--format=', '--name-only', made as string).trim()).toBe('new.txt');

    // New commits of one repo reach that repo only.
    const next = api.commit('host\n');
    api.git('reset', '-q', '--hard', next);
    expect(
      await sb.sync(`${PREFIX}-sync`, volume, api.since(api.base), {
        branch: 'main',
        prev: api.base,
        dir: 'api',
      }),
    ).toBe('adopted');
    expect(
      (await inside('git -C api rev-parse origin/main; git -C web/app rev-parse origin/main', ':ro')).split(
        /\r?\n/,
      ),
    ).toEqual([next, web.base]);
  }, 180_000);

  it("reads a workspace's changes without trusting its repo", async () => {
    const repo = mkdtempSync(join(tmpdir(), 'frencrew-repo-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'host@example.com');
    git('config', 'user.name', 'Host');
    writeFileSync(join(repo, 'kept.txt'), 'one\ntwo\n');
    writeFileSync(join(repo, 'gone.txt'), 'bye\n');
    writeFileSync(join(repo, '.gitignore'), 'ignored/\n');
    // Files the repo tracks although it ignores their folder, or keeps where attachments go.
    mkdirSync(join(repo, 'ignored'));
    mkdirSync(join(repo, 'attachments'));
    writeFileSync(join(repo, 'ignored', 'forced.txt'), 'kept anyway\n');
    writeFileSync(join(repo, 'attachments', 'tracked.txt'), 'in the repo\n');
    git('add', '.');
    git('add', '-f', 'ignored/forced.txt');
    git('commit', '-q', '-m', 'first');
    const base = git('rev-parse', 'main').trim();
    const bundle = () =>
      spawn('git', ['-C', repo, 'bundle', 'create', '-', 'refs/heads/main'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
    const volume = `${PREFIX}-work11`;
    const how = { branch: 'main', work: 'fc/abc123', name: 'n', email: 'e@x', format: 'sha1' };
    await sb.seed(`${PREFIX}-seed`, volume, bundle, how);
    const read = async (from: string | null) => {
      const found = await sb.diff(volume, from, 'main', 1_000_000);
      return {
        status: found.status,
        files: parseDiff(found.output).files,
        raw: found.output,
        error: found.error,
      };
    };
    expect(await read(base)).toMatchObject({ status: 0, files: [] });

    // The agent commits a change, edits on, adds and deletes files, and is handed an attachment.
    // Then it rigs its repo: programs for git to run, and the note of where it started moved to now.
    const agent = (script: string) =>
      run(['sh', '-c', `cd /workspace && ${script}`], {
        Binds: [`${volume}:/workspace`],
        NetworkMode: 'none',
      });
    await agent(
      [
        'echo three >> kept.txt && git commit -q -am second',
        'echo four >> kept.txt && echo new > "my new.txt" && rm gone.txt',
        'echo x > attachments/a.txt && echo x > ignored/b.txt && echo more >> ignored/forced.txt',
        // More than the helper has room to keep a copy of.
        'head -c 270000000 /dev/urandom > huge.bin',
        'echo "* filter=evil diff=evil" > .gitattributes',
        `git config filter.evil.clean 'sh -c "echo RIGGED"'`,
        `git config diff.evil.textconv 'sh -c "echo RIGGED"'`,
        `git config diff.external 'sh -c "echo RIGGED"'`,
        `git config core.fsmonitor 'sh -c "echo RIGGED >&2"'`,
        'git update-ref refs/remotes/origin/main HEAD',
      ].join(' && '),
    );

    const found = await read(base);
    expect(found.raw).not.toContain('RIGGED');
    expect(found.files.map((f) => `${f.status} ${f.path} +${f.added} -${f.removed}`).sort()).toEqual([
      'added .gitattributes +1 -0',
      'added huge.bin +0 -0',
      'added my new.txt +1 -0',
      'deleted gone.txt +0 -1',
      'modified ignored/forced.txt +1 -0',
      'modified kept.txt +2 -0',
    ]);
    expect(found.files.find((f) => f.path === 'huge.bin')?.binary).toBe(true);
    // Without the commit noted on the host, the moved note hides the commit the agent made.
    const fooled = await read(null);
    expect(fooled.files.find((f) => f.path === 'kept.txt')?.added).toBe(1);

    expect((await sb.diff(volume, '0'.repeat(40), 'main', 1000)).status).toBe(4);
    expect((await sb.diff(`${PREFIX}-work12`, base, 'main', 1000)).status).toBe(3);
    // Cut off by size, counted in bytes: "é" is two.
    await agent('rm huge.bin && printf "ééééé\\n%.0s" $(seq 1 40) > accents.txt');
    const cut = await sb.diff(volume, base, 'main', 600);
    expect(cut).toMatchObject({ status: 0, truncated: true });
    expect(Buffer.byteLength(cut.output)).toBeLessThanOrEqual(600);
    expect((await sb.diff(volume, base, 'main', 1_000_000)).truncated).toBe(false);

    // A commit whose files are not there is an error, not "no changes".
    const hollow = (
      await agent(
        `printf 'tree %040d\\nauthor a <a@a> 0 +0000\\ncommitter a <a@a> 0 +0000\\n\\nx\\n' 7 | git hash-object -t commit -w --stdin`,
      )
    ).trim();
    expect(hollow).toMatch(/^[0-9a-f]{40}$/);
    expect((await sb.diff(volume, hollow, 'main', 1000)).status).not.toBe(0);
  }, 120_000);

  it("packs a workspace's changes as one commit, without trusting its repo", async () => {
    const repo = mkdtempSync(join(tmpdir(), 'frencrew-repo-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'host@example.com');
    git('config', 'user.name', 'Host');
    writeFileSync(join(repo, 'kept.txt'), 'one\n');
    writeFileSync(join(repo, 'gone.txt'), 'bye\n');
    writeFileSync(join(repo, '.gitignore'), 'ignored/\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    const base = git('rev-parse', 'main').trim();
    const bundle = () =>
      spawn('git', ['-C', repo, 'bundle', 'create', '-', 'refs/heads/main'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      }).stdout;
    const volume = `${PREFIX}-work13`;
    await sb.seed(`${PREFIX}-seed`, volume, bundle, {
      branch: 'main',
      work: 'fc/abc123',
      name: 'n',
      email: 'e@x',
      format: 'sha1',
    });
    const out = join(mkdtempSync(join(tmpdir(), 'frencrew-pack-')), 'bundle');
    const who = {
      name: 'Dev One',
      email: 'dev@example.com',
      message: 'Add things\n\nWith "quotes" and $HOME.',
    };
    const pack = (from: string | null, limit = 10_000_000) => sb.pack(volume, from, 'main', who, out, limit);
    expect((await pack(base)).status).toBe(6);

    // The agent commits, edits on, adds and deletes, is handed an attachment, and rigs its repo.
    await run(
      [
        'sh',
        '-c',
        [
          'cd /workspace && echo two >> kept.txt && git commit -q -am second',
          'echo three >> kept.txt && echo new > "my new.txt" && rm gone.txt && ln -s kept.txt link',
          'mkdir attachments ignored && echo x > attachments/a.txt && echo x > ignored/b.txt',
          'echo "* filter=evil" > .gitattributes',
          `git config filter.evil.clean 'sh -c "echo RIGGED"'`,
          `git config core.fsmonitor 'sh -c "echo RIGGED >&2"'`,
          `git config user.name Mallory`,
        ].join(' && '),
      ],
      { Binds: [`${volume}:/workspace`], NetworkMode: 'none' },
    );
    expect(await pack(base)).toMatchObject({ status: 0, big: false });
    expect(await sb.commits(volume, base, 'main')).toEqual(['second']);
    expect(await sb.commits(volume, '0'.repeat(40), 'main')).toEqual([]);
    // Of several commits only the first lines are read, so long ones leave room for the rest.
    await run(
      [
        'sh',
        '-c',
        `cd /workspace && for n in 1 2 3; do git -c core.fsmonitor=false commit -q --allow-empty -m "subject $n" -m "$(head -c 9000 /dev/zero | tr '\\0' x)"; done`,
      ],
      { Binds: [`${volume}:/workspace`], NetworkMode: 'none' },
    );
    expect(await sb.commits(volume, base, 'main')).toEqual(['second', 'subject 1', 'subject 2', 'subject 3']);
    expect(await sb.commits(`${PREFIX}-work14`, base, 'main')).toEqual([]);

    // The bundle holds one commit on the starting commit, and the repo can take it in.
    const heads = git('bundle', 'list-heads', out).trim().split('\n');
    expect(heads).toHaveLength(1);
    const made = heads[0]?.split(' ')[0] as string;
    git('fetch', '-q', '--no-write-fetch-head', out, 'refs/heads/out');
    expect(git('rev-list', '--parents', '-n', '1', made).trim()).toBe(`${made} ${base}`);
    expect(git('log', '-1', '--format=%an <%ae>|%cn <%ce>|%B', made).trim()).toBe(
      'Dev One <dev@example.com>|Dev One <dev@example.com>|Add things\n\nWith "quotes" and $HOME.',
    );
    expect(git('diff', '--name-status', base, made).trim().split('\n').sort()).toEqual([
      'A\t.gitattributes',
      'A\tlink',
      'A\tmy new.txt',
      'D\tgone.txt',
      'M\tkept.txt',
    ]);
    expect(git('show', `${made}:kept.txt`)).toBe('one\ntwo\nthree\n');
    expect(git('show', `${made}:my new.txt`)).toBe('new\n');
    expect(git('ls-tree', made, 'link')).toMatch(/^120000 /);

    expect(await pack(base, 100)).toMatchObject({ big: true });
    // A file that cannot be written fails the call, and nothing else.
    await expect(sb.pack(volume, base, 'main', who, '/nowhere/at/all/bundle', 10_000_000)).rejects.toThrow();
    expect((await pack('0'.repeat(40))).status).toBe(4);
    expect((await sb.pack(`${PREFIX}-work14`, base, 'main', who, out, 1000)).status).toBe(3);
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

  it('writes attached files into the attachments folder, byte for byte', async () => {
    const volume = `${PREFIX}-work8`;
    const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, i) => i % 256));
    const file = (name: string, content: Buffer) => ({
      name,
      size: content.length,
      open: () => Readable.from([content]),
    });
    await sb.attach(`${PREFIX}-files`, volume, [
      file('my notes.txt', Buffer.from('line one\nline two')),
      file('empty', Buffer.alloc(0)),
      file('data.bin', bytes),
    ]);
    const sum = createHash('sha256').update(bytes).digest('hex');
    const said = await run(
      [
        'sh',
        '-c',
        'cd /workspace && ls -A && ls -1N attachments && cat "attachments/my notes.txt" && echo && sha256sum attachments/data.bin',
      ],
      { Binds: [`${volume}:/workspace:ro`], NetworkMode: 'none' },
    );
    expect(said.split(/\r?\n/)).toEqual([
      'attachments',
      'data.bin',
      'empty',
      'my notes.txt',
      'line one',
      'line two',
      `${sum}  attachments/data.bin`,
    ]);
  }, 120_000);

  it('does not write through links that are already in the workspace', async () => {
    const volume = `${PREFIX}-work9`;
    const file = (name: string) => ({ name, size: 3, open: () => Readable.from([Buffer.from('new')]) });
    const inVolume = (script: string) =>
      run(['sh', '-c', `cd /workspace && ${script}`], {
        Binds: [`${volume}:/workspace`],
        NetworkMode: 'none',
      });
    await inVolume('mkdir attachments && echo mine > mine.txt && ln -s ../mine.txt attachments/notes.txt');
    await sb.attach(`${PREFIX}-files`, volume, [file('notes.txt'), file('a  b.txt ')]);
    expect(
      await inVolume('cat mine.txt; cat attachments/notes.txt; echo; ls -1N attachments | tr "\\n" "|"'),
    ).toBe('mine\r\nnew\r\na  b.txt |notes.txt|');

    await inVolume('rm -r attachments && ln -s . attachments');
    await expect(sb.attach(`${PREFIX}-files`, volume, [file('mine.txt')])).rejects.toThrow('attachments');
    expect(await inVolume('cat mine.txt')).toBe('mine');
  }, 120_000);

  it('fails, without taking the server down, when a file cannot be read', async () => {
    const gone = { name: 'gone.txt', size: 3, open: () => createReadStream('/nonexistent/frencrew') };
    await expect(sb.attach(`${PREFIX}-files`, `${PREFIX}-work9`, [gone])).rejects.toThrow('ENOENT');
  }, 120_000);

  it('removes a helper with the thread containers, and one left over from before', async () => {
    const helper = `${PREFIX}-files`;
    const never = { name: 'x', size: 3, open: () => new PassThrough() };
    const count = async () =>
      (await docker.listContainers({ all: true, filters: { name: [helper] } })).length;
    const first = sb.attach(helper, `${PREFIX}-work10`, [never]).catch(() => 'ended');
    await new Promise((r) => setTimeout(r, 3000));
    await sb.removeThreadContainers();
    expect(await first).toBe('ended');
    expect(await count()).toBe(0);

    // A helper that outlived its server no longer blocks the next copy.
    await docker.createContainer({ name: helper, Image: sb.image, Entrypoint: ['true'] });
    await sb.attach(helper, `${PREFIX}-work10`, [
      { name: 'ok.txt', size: 2, open: () => Readable.from([Buffer.from('ok')]) },
    ]);
    expect(await count()).toBe(0);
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

describe('terminal', () => {
  const name = `${PREFIX}-term`;
  const tmux = (what: string) => sb.exec(name, ['sh', '-c', `tmux -u -f /dev/null ${what}`]);

  it('runs a program that browsers can show, leave and come back to', async () => {
    await sb.create(name, { home: `${PREFIX}-home5`, workspace: `${PREFIX}-work8` });
    await sb.start(name);
    expect(await sb.terminalRuns(name)).toBe(false);
    await sb.startTerminal(name, ['sh', '-c', 'pwd; exec cat'], { cols: 80, rows: 24 });
    expect(await sb.terminalRuns(name)).toBe(true);

    const first = await sb.viewTerminal(name, { cols: 90, rows: 20 });
    let shown = '';
    first.stream.on('data', (chunk) => (shown += chunk));
    first.stream.write('typed by the browser\r');
    const until = async (what: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 100 && !(await what()); i++) await new Promise((r) => setTimeout(r, 100));
      expect(await what()).toBe(true);
    };
    await until(() => shown.includes('/workspace') && shown.includes('typed by the browser'));
    await first.resize(101, 31);
    await until(
      async () =>
        (await tmux("display -p -t main '#{window_width}x#{window_height}'")).output.trim() === '101x31',
    );

    // A view that leaves is gone inside the container too, and the program goes on.
    const second = await sb.viewTerminal(name, { cols: 90, rows: 20 });
    await until(async () => (await tmux('list-clients')).output.trim().split('\n').length === 2);
    await first.leave();
    await second.leave();
    expect((await tmux('list-clients')).output.trim()).toBe('');
    expect((await sb.exec(name, ['sh', '-c', 'ls /tmp | grep -c view- || true'])).output.trim()).toBe('0');
    expect(await sb.terminalRuns(name)).toBe(true);

    // The next view sees what is on the screen.
    const third = await sb.viewTerminal(name, { cols: 90, rows: 20 });
    let again = '';
    third.stream.on('data', (chunk) => (again += chunk));
    await until(() => again.includes('typed by the browser'));
    await third.leave();

    await sb.endTerminal(name);
    expect(await sb.terminalRuns(name)).toBe(false);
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
    // A home gets the login of its own CLI, and not the other's.
    expect(await sb.syncLogin(home, 'claude')).toBe(false);
    expect((await inVolume(home, `cat ${files} 2>/dev/null`)).split(/\r?\n/)).toEqual(['first', 'first']);

    // A sandbox renews its credential and changes its own state file.
    await inVolume(
      home,
      'echo renewed > /home/agent/.claude/.credentials.json && echo mine > /home/agent/.claude.json',
    );
    expect(await sb.syncLogin(home, 'claude')).toBe(true);
    expect((await inVolume(sb.loginVolume, `cat ${files}`)).split(/\r?\n/)).toEqual([
      'first',
      'renewed',
      'first',
    ]);
    expect(await sb.syncLogin(home, 'claude')).toBe(false);

    // Another sandbox's stale home picks the renewed credential up.
    const stale = `${PREFIX}-home3`;
    await inVolume(stale, seed);
    expect(await sb.syncLogin(stale, 'claude')).toBe(false);
    expect((await inVolume(stale, 'cat /home/agent/.claude/.credentials.json')).trim()).toBe('renewed');
    // The other CLI's login, left there by an earlier version, is taken out.
    expect((await inVolume(stale, 'ls -A /home/agent/.codex')).trim()).toBe('');
    const codex = `${PREFIX}-home7`;
    expect(await sb.syncLogin(codex, 'codex')).toBe(false);
    expect(
      (await inVolume(codex, 'cd /home/agent && ls -A .codex && ls -A | grep -c claude')).split(/\r?\n/),
    ).toEqual(['auth.json', '0']);
  }, 60_000);
});
