import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, createWriteStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Transform, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import Docker from 'dockerode';
import type { Cli, Versions } from '../shared/types.ts';
import { toolLines, toolOf } from './tools.ts';

const SANDBOX_DIR = fileURLToPath(new URL('../../sandbox', import.meta.url));
export const SKILLS_DIR = fileURLToPath(new URL('../../skills', import.meta.url));
const IMAGE_FILES = ['Dockerfile', 'entrypoint.sh', 'firewall.sh', 'proxy.mjs', 'browser.mjs', 'view.mjs'];
const IMAGE_REPO = 'frencrew-sandbox';
const THREAD_LABEL = 'frencrew.thread';
const OFFLINE_LABEL = 'frencrew.offline';
const BROWSER_LABEL = 'frencrew.browser';
const PROXY_PORT = 3128;
// Where a sandbox finds its browser.
export const BROWSER_PORT = 9222;
// All an offline sandbox can reach: what Claude and Codex need to talk to their models and renew
// their logins.
const OFFLINE_HOSTS = [
  'api.anthropic.com',
  'mcp-proxy.anthropic.com',
  'platform.claude.com',
  'chatgpt.com',
  'auth.openai.com',
  'api.openai.com',
];
// A thread's terminal is a tmux session, so it outlives the browsers that show it.
const TMUX = ['tmux', '-u', '-f', '/dev/null'];
const TERMINAL = 'main';
const LOCKED = { ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'] };

// What a thread's sandbox may touch. All of it is enforced from outside the sandbox.
// `browser`: it has one, which opens only what runs in the sandbox, or any website.
export type Access = { readOnly?: boolean; offline?: boolean; browser?: 'local' | 'any' };
// `back`: credentials, which a sandbox may renew. `.claude.json` also holds a thread's own state.
const LOGIN_FILES = [
  { cli: 'claude', file: '.claude.json', back: false },
  { cli: 'claude', file: '.claude/.credentials.json', back: true },
  { cli: 'codex', file: '.codex/auth.json', back: true },
];

const VERSION = /^\d+\.\d+\.\d+$/;
const PARTS = ['CLAUDE_CODE', 'CLAUDE_ACP', 'CODEX', 'CODEX_ACP'] as const;
// How many updates can be rolled back.
const MAX_HISTORY = 20;

// Versions as given, if each is a plain version number: they end up in a command of the image's build.
export function readVersions(given: unknown): Versions | null {
  const found = (given ?? {}) as Record<string, unknown>;
  const all = PARTS.every((part) => typeof found[part] === 'string' && VERSION.test(found[part]));
  return all ? (Object.fromEntries(PARTS.map((part) => [part, found[part]])) as Versions) : null;
}

export type Sandboxes = ReturnType<typeof createSandboxes>;

// `versionsFile`: where the versions the user chose over the tested ones are kept, if anywhere.
export function createSandboxes(prefix: string, docker = new Docker(), versionsFile?: string) {
  const network = `${prefix}-open`;
  // No route out at all. Offline sandboxes sit here, with the proxy as their only neighbour of use.
  const offline = `${prefix}-offline`;
  const proxy = `${prefix}-proxy`;
  const loginVolume = `${prefix}-login`;
  const labels = { 'frencrew.prefix': prefix };
  const dockerfile = readFileSync(join(SANDBOX_DIR, 'Dockerfile'), 'utf8');
  const tested = readVersions(
    Object.fromEntries(
      [...dockerfile.matchAll(/^ARG (\w+)=(\S+)$/gm)].map(([, name, value]) => [name, value]),
    ),
  );
  if (!tested) throw new Error('the Dockerfile does not name the versions to install');
  // The tools as they are kept: what was typed for each, of those that still name a tool.
  const known = (keys: unknown) =>
    Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string' && !!toolOf(key)) : [];
  // The Dockerfile with the lines that install the tools that were added.
  const dockerfileWith = (added: string[]) => dockerfile.replace(/^# @tools$/m, toolLines(added));
  // An image is named by what it is built from, so another choice of versions or tools is another image.
  const tagOf = (chosen: Versions, added: string[]) => {
    const hash = createHash('sha256');
    hash.update(dockerfileWith(added));
    for (const file of IMAGE_FILES)
      if (file !== 'Dockerfile') hash.update(readFileSync(join(SANDBOX_DIR, file)));
    if (JSON.stringify(chosen) !== JSON.stringify(tested)) hash.update(JSON.stringify(chosen));
    return `${IMAGE_REPO}:${hash.digest('hex').slice(0, 12)}`;
  };
  // What was chosen over the Dockerfile's versions, and what was installed before each update,
  // oldest first: a rollback goes back one update at a time.
  // `tools`: the tools the user added to the image, in the order they were added.
  const saved = (): { installed: Versions | null; history: Versions[]; tools: string[] } => {
    try {
      const kept = JSON.parse(readFileSync(versionsFile as string, 'utf8'));
      const history = Array.isArray(kept.history) ? kept.history.map(readVersions) : [];
      return {
        installed: readVersions(kept.installed),
        history: history.filter((v: unknown) => v !== null),
        tools: known(kept.tools),
      };
    } catch {
      return { installed: null, history: [], tools: [] };
    }
  };
  const kept = saved();
  let installed = kept.installed ?? tested;
  let history = kept.history;
  let added = kept.tools;
  let image = tagOf(installed, added);
  let building: Promise<string> | undefined;
  let imageState: 'missing' | 'building' | 'ready' | 'failed' = 'missing';

  // Builds the image with other versions or tools and uses it from then on: for new sandboxes,
  // as the ones that run keep theirs. If it does not build, the image there was stays in use.
  async function rebuild(chosen: Versions, earlier: Versions[], tools = added) {
    const before = { installed, added, image };
    installed = chosen;
    added = tools;
    image = tagOf(chosen, tools);
    building = undefined;
    try {
      await ensureImage();
    } catch (error) {
      ({ installed, added, image } = before);
      building = undefined;
      await ensureImage().catch(() => {});
      throw error;
    }
    history = earlier;
    if (!versionsFile) return;
    if (!history.length && !added.length && JSON.stringify(chosen) === JSON.stringify(tested)) {
      rmSync(versionsFile, { force: true });
    } else {
      writeFileSync(versionsFile, JSON.stringify({ installed, history, tools: added }), { mode: 0o600 });
    }
  }
  const setVersions = (chosen: Versions, earlier: Versions[]) => rebuild(chosen, earlier);

  // Builds the image with another list of tools.
  const setTools = (tools: string[]) =>
    JSON.stringify(known(tools)) === JSON.stringify(added)
      ? Promise.resolve()
      : rebuild(installed, history, known(tools));

  // What the image in use weighs: each of its layers with the command that made it, newest first,
  // and `size`, their sum, which is what its files weigh. `disk`: what Docker says the image takes
  // on disk, which is more where Docker also keeps a packed copy. Null while there is no image.
  async function weigh() {
    if (imageState !== 'ready') return null;
    const [history, usage] = await Promise.all([
      docker.getImage(image).history() as Promise<{ CreatedBy: string; Size: number }[]>,
      (docker.df() as Promise<{ Images?: { RepoTags?: string[]; Size: number }[] }>).catch(() => null),
    ]);
    const layers = history.map((layer) => ({ by: layer.CreatedBy, size: layer.Size }));
    const size = layers.reduce((sum, layer) => sum + layer.size, 0);
    const disk = usage?.Images?.find((found) => found.RepoTags?.includes(image))?.Size ?? size;
    return { size, disk, layers };
  }

  // Installs other versions, and remembers the ones there were.
  const update = (chosen: Versions) =>
    JSON.stringify(chosen) === JSON.stringify(installed)
      ? Promise.resolve()
      : setVersions(chosen, [...history, installed].slice(-MAX_HISTORY));

  // Back to what was installed before the last update.
  const rollback = () => {
    const previous = history.at(-1);
    return previous ? setVersions(previous, history.slice(0, -1)) : Promise.resolve();
  };

  function ensureImage(): Promise<string> {
    if (!building) {
      imageState = 'building';
      building = buildImage().then(
        (tag) => {
          imageState = 'ready';
          return tag;
        },
        (error) => {
          imageState = 'failed';
          building = undefined;
          throw error;
        },
      );
    }
    return building;
  }

  async function buildImage() {
    const existing = await docker.listImages({ filters: { reference: [IMAGE_REPO] } });
    if (existing.some((i) => i.RepoTags?.includes(image))) return image;
    // The Dockerfile is written for the tools that were added, so it is built from a copy.
    const context = mkdtempSync(join(tmpdir(), 'frencrew-image-'));
    for (const file of IMAGE_FILES) copyFileSync(join(SANDBOX_DIR, file), join(context, file));
    writeFileSync(join(context, 'Dockerfile'), dockerfileWith(added));
    try {
      const stream = await docker.buildImage(
        { context, src: IMAGE_FILES },
        { t: image, buildargs: installed },
      );
      await new Promise<void>((resolve, reject) =>
        docker.modem.followProgress(stream, (error: Error | null, output: { error?: string }[]) => {
          const failed = error?.message ?? output.find((o) => o.error)?.error;
          failed ? reject(new Error(failed)) : resolve();
        }),
      );
    } finally {
      rmSync(context, { recursive: true, force: true });
    }
    for (const old of existing.flatMap((i) => i.RepoTags ?? []).filter((t) => t !== image)) {
      await docker
        .getImage(old)
        .remove()
        .catch(() => {});
    }
    return image;
  }

  let sized: Promise<{ Memory: number; NanoCpus: number; PidsLimit: number }> | undefined;
  // What one thread's sandbox may use: half of what Docker has, and never less than a build or a
  // test run needs. A cap, not a share set aside, so idle sandboxes cost nothing.
  function limits() {
    sized ??= docker.info().then(
      (host: { MemTotal?: number; NCPU?: number }) => ({
        Memory: Math.max(2 * 2 ** 30, Math.floor((host.MemTotal ?? 0) / 2)),
        NanoCpus: Math.max(2, Math.floor((host.NCPU ?? 0) / 2)) * 1e9,
        // Test runners and builds start hundreds of processes. This still stops a fork bomb.
        PidsLimit: 4096,
      }),
      () => ({ Memory: 2 * 2 ** 30, NanoCpus: 2e9, PidsLimit: 4096 }),
    );
    return sized;
  }

  const networks = new Map<string, Promise<void>>();
  // Once per network, however many sandboxes start together.
  function ensureNetwork(name: string) {
    let ready = networks.get(name);
    if (!ready) {
      ready = createNetwork(name).catch((error) => {
        networks.delete(name);
        throw error;
      });
      networks.set(name, ready);
    }
    return ready;
  }

  async function createNetwork(name: string) {
    const found = await docker.listNetworks({ filters: { name: [name] } });
    if (found.some((n) => n.Name === name)) return;
    await docker.createNetwork({ Name: name, Driver: 'bridge', Internal: name === offline, Labels: labels });
  }

  // Runs a throwaway container from the sandbox image and returns its exit code.
  async function helper(config: Docker.ContainerCreateOptions) {
    const container = await docker.createContainer({ Image: await ensureImage(), Labels: labels, ...config });
    try {
      await container.start();
      return (await container.wait()).StatusCode as number;
    } finally {
      await container.remove({ force: true });
    }
  }

  async function create(
    name: string,
    volumes: { home: string; workspace?: string },
    thread = false,
    access: Access = {},
    // The user's own skills for this sandbox, each a folder on this computer.
    skills: { name: string; path: string }[] = [],
    // The folder with the transcripts of its project's conversations, which it may only read.
    conversations?: string,
  ) {
    await ensureNetwork(access.offline ? offline : network);
    const binds = [`${volumes.home}:/home/agent`, `${SKILLS_DIR}:/skills:ro`];
    if (volumes.workspace) binds.push(`${volumes.workspace}:/workspace${access.readOnly ? ':ro' : ''}`);
    const via = `http://${proxy}:${PROXY_PORT}`;
    const Image = await ensureImage();
    await docker.createContainer({
      name,
      Image,
      Labels: {
        ...labels,
        ...(thread && { [THREAD_LABEL]: 'true' }),
        ...(access.offline && { [OFFLINE_LABEL]: 'true' }),
        ...(access.browser && hasBrowser() && { [BROWSER_LABEL]: access.browser }),
      },
      Env: access.offline ? [`HTTPS_PROXY=${via}`, `https_proxy=${via}`] : [],
      HostConfig: {
        ...LOCKED,
        Binds: binds,
        // Unlike a bind written as text, this makes no folder where one is missing, and takes any path.
        Mounts: [
          ...skills.map((skill) => ({ Source: skill.path, Target: `/skills-user/${skill.name}` })),
          ...(conversations ? [{ Source: conversations, Target: '/conversations' }] : []),
        ].map((mount) => ({ Type: 'bind' as const, ReadOnly: true, ...mount })),
        NetworkMode: access.offline ? offline : network,
        Tmpfs: { '/tmp': 'rw,exec,nosuid,size=512m' },
        ...(await limits()),
      },
    });
  }

  async function gateway() {
    const ip = (await docker.getNetwork(network).inspect()).IPAM?.Config?.[0]?.Gateway;
    if (!ip) throw new Error(`network ${network} has no gateway`);
    return ip;
  }

  const hasBrowser = () => added.includes('browser');
  // Its container, and the volume with what it remembers.
  const browserOf = (name: string) => `${name}-browser`;

  // The sandbox's browser, in a container of its own that shares only the sandbox's network: a page
  // that breaks out of the browser finds no workspace and no login there.
  async function startBrowser(name: string, image: string) {
    const container = await docker.createContainer({
      name: browserOf(name),
      Image: image,
      Labels: { ...labels, [THREAD_LABEL]: 'true' },
      User: 'browser',
      Env: ['HOME=/tmp'],
      WorkingDir: '/tmp',
      Entrypoint: ['tini', '--', 'node', '/usr/local/bin/browser.mjs'],
      Cmd: [String(BROWSER_PORT)],
      HostConfig: {
        ...LOCKED,
        NetworkMode: `container:${name}`,
        Binds: [`${browserOf(name)}:/profile`],
        Tmpfs: { '/tmp': 'rw,nosuid,size=1g' },
        ShmSize: 512 * 2 ** 20,
        ...(await limits()),
        Memory: 2 * 2 ** 30,
        PidsLimit: 1024,
      },
    });
    await container.start();
  }

  // Starts the sandbox, then a short-lived helper with NET_ADMIN applies the firewall to its network.
  async function start(name: string) {
    const container = docker.getContainer(name);
    const { Config, Image } = await container.inspect();
    const browser = Config.Labels?.[BROWSER_LABEL];
    const rules =
      Config.Labels?.[OFFLINE_LABEL] === 'true'
        ? ['offline', await ensureProxy(), String(PROXY_PORT)]
        : ['open', await gateway()];
    await container.start();
    // Together: the browser opens nothing until something in the sandbox asks it to.
    const [status] = await Promise.all([
      helper({
        User: 'root',
        Entrypoint: ['firewall.sh'],
        Cmd: [...rules, browser ?? 'none'],
        HostConfig: { ...LOCKED, NetworkMode: `container:${name}`, CapAdd: ['NET_ADMIN'] },
      }),
      browser && startBrowser(name, Image),
    ]);
    if (status !== 0) {
      await remove(name);
      throw new Error(`firewall setup failed for ${name}`);
    }
  }

  // The proxy's address on the offline network, if it is running from the current image.
  async function proxyAddress() {
    const found = await docker
      .getContainer(proxy)
      .inspect()
      .catch(() => null);
    if (!found?.State.Running || found.Config.Image !== image) return undefined;
    return found.NetworkSettings.Networks[offline]?.IPAddress || undefined;
  }

  let proxyStarting: Promise<string> | undefined;
  // One proxy serves every offline sandbox. It starts when the first one needs it.
  async function ensureProxy() {
    if (proxyStarting) return proxyStarting;
    const address = await proxyAddress();
    if (address) return address;
    proxyStarting ??= startProxy().finally(() => {
      proxyStarting = undefined;
    });
    return proxyStarting;
  }

  // It reaches the internet like an open sandbox does, firewall included, and joins the offline network.
  async function startProxy() {
    await Promise.all([ensureNetwork(network), ensureNetwork(offline)]);
    await remove(proxy);
    await docker.createContainer({
      name: proxy,
      Image: await ensureImage(),
      // Labelled like a thread's sandbox so it goes when they do, and never outlives the server.
      Labels: { ...labels, [THREAD_LABEL]: 'true' },
      Entrypoint: ['tini', '--', 'node', '/usr/local/bin/proxy.mjs'],
      Cmd: [String(PROXY_PORT), ...OFFLINE_HOSTS],
      HostConfig: { ...LOCKED, NetworkMode: network, Memory: 2 ** 27, PidsLimit: 64 },
    });
    await docker.getNetwork(offline).connect({ Container: proxy });
    await start(proxy);
    const address = await proxyAddress();
    if (!address) throw new Error('the offline proxy did not start');
    return address;
  }

  // Fills an empty workspace volume with a repo: the bundle's branch, checked out on a new work branch.
  // A helper that mounts only that volume does it, so it works for read-only and stopped sandboxes.
  // A workspace that was already filled is left alone.
  // Runs a script in a helper that mounts only a workspace, with `input` as what it reads.
  // Removing the container `name` ends it.
  // What a container that ran without a terminal wrote. Docker frames it: a type byte (1 for
  // output, 2 for errors), three zeros, a length, then that many bytes.
  async function written(container: Docker.Container) {
    const log = (await container.logs({ stdout: true, stderr: true })) as unknown as Buffer;
    const said: Record<number, Buffer[]> = { 1: [], 2: [] };
    for (let at = 0; at + 8 <= log.length; ) {
      const size = log.readUInt32BE(at + 4);
      said[log[at] as number]?.push(log.subarray(at + 8, at + 8 + size));
      at += 8 + size;
    }
    return { output: Buffer.concat(said[1] ?? []), error: Buffer.concat(said[2] ?? []).toString() };
  }

  // Returns what the script wrote.
  async function feed(
    name: string,
    workspace: string,
    script: string,
    env: string[],
    // Called once the helper is ready to read: output of a finished process that nobody reads is thrown away.
    input: () => Readable,
    what: string,
  ) {
    // One left behind by a server that stopped mid-copy would hold the name.
    await remove(name);
    const container = await docker.createContainer({
      name,
      Image: await ensureImage(),
      Labels: { ...labels, [THREAD_LABEL]: 'true' },
      User: 'agent',
      Entrypoint: ['sh', '-c', script],
      Env: env,
      AttachStdin: true,
      OpenStdin: true,
      StdinOnce: true,
      HostConfig: {
        ...LOCKED,
        Binds: [`${workspace}:/workspace`],
        NetworkMode: 'none',
        Tmpfs: { '/tmp': 'rw,size=64m' },
      },
    });
    let source: Readable | undefined;
    let unread: Error | undefined;
    try {
      const stdin = await container.attach({ stream: true, stdin: true, hijack: true });
      // The helper may stop reading early.
      stdin.on('error', () => {});
      await container.start();
      source = input();
      // Input that cannot be read ends the helper, which would otherwise wait for the rest.
      source.on('error', (error) => {
        unread = error;
        remove(name).catch(() => {});
      });
      source.pipe(stdin);
      const status = await container.wait().then(
        (ended) => ended.StatusCode,
        () => -1,
      );
      if (unread) throw new Error(`${what} failed: ${unread.message}`);
      if (status !== 0) {
        const said = await container.logs({ stdout: true, stderr: true }).then(
          (log) => log.toString('latin1'),
          () => '',
        );
        throw new Error(
          `${what} failed: ${said
            .replace(/[^ -~]+/g, ' ')
            .trim()
            .slice(-300)}`,
        );
      }
      return (await written(container)).output.toString();
    } finally {
      source?.destroy();
      await remove(name);
    }
  }

  // Fills a project thread's workspace from a bundle of its branch, unless that was done before.
  // Returns the commit the workspace started from, which is the bundle's only when it was just filled.
  // Attached files are kept out of git there, so they are not committed by accident.
  // The helper runs under the thread's own container name, so stopping the thread ends it.
  async function seed(
    name: string,
    workspace: string,
    bundle: () => Readable,
    // `dir`: where in the workspace the repo goes, when that is not the whole of it.
    repo: { branch: string; work: string; name: string; email: string; format: string; dir?: string },
  ) {
    const script = `mkdir -p "/workspace/$DIR" && cd "/workspace/$DIR" || exit 1
if [ "$(git config --local frencrew.seeded 2>/dev/null)" != true ]; then
find . -mindepth 1 -delete
git init -q --object-format="$FORMAT" . && cat > .git/in.bundle &&
git fetch -q .git/in.bundle "refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" && rm .git/in.bundle &&
git checkout -q -b "$WORK" "origin/$BRANCH" &&
git config user.name "$NAME" && git config user.email "$EMAIL" &&
echo attachments/ >> .git/info/exclude && git config frencrew.seeded true || exit 1
fi
git rev-parse --verify -q "refs/remotes/origin/$BRANCH^{commit}" || true`;
    const env = [
      `BRANCH=${repo.branch}`,
      `WORK=${repo.work}`,
      `NAME=${repo.name}`,
      `EMAIL=${repo.email}`,
      `FORMAT=${repo.format}`,
      `DIR=${repo.dir ?? ''}`,
    ];
    const commit = (
      await feed(name, workspace, script, env, bundle, 'copying the repo into the sandbox')
    ).trim();
    return /^[0-9a-f]{40,64}$/.test(commit) ? commit : undefined;
  }

  // Brings a workspace's note of where `branch` is in the user's repo up to date, from a bundle of
  // the commits it lacks. The files and the work branch stay as they are, unless nothing was done
  // there yet: then they move along with the branch (`forwarded`). `adopted`: the work already
  // builds on `prev`, the newest commit the workspace was given before. Git's hooks stay off.
  async function sync(
    name: string,
    workspace: string,
    bundle: () => Readable,
    repo: { branch: string; prev: string; dir?: string },
  ) {
    const script = `cd "/workspace/$DIR" && [ -d .git ] || exit 3
cat > .git/in.bundle || exit 1
git() { command git -c core.hooksPath=/dev/null "$@"; }
head=$(git rev-parse -q --verify 'HEAD^{commit}')
state=fetched
if [ "$head" = "$PREV" ] && [ -z "$(git status --porcelain 2>/dev/null | head -c 1)" ]; then state=clean
elif [ -n "$head" ] && git merge-base --is-ancestor "$PREV" "$head" 2>/dev/null; then state=adopted; fi
git fetch -q .git/in.bundle "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"; fetched=$?
rm -f .git/in.bundle; [ $fetched = 0 ] || exit 1
if [ $state = clean ]; then
  git merge -q --ff-only "refs/remotes/origin/$BRANCH" >/dev/null 2>&1 && state=forwarded || state=fetched
fi
echo $state`;
    const env = [`BRANCH=${repo.branch}`, `PREV=${repo.prev}`, `DIR=${repo.dir ?? ''}`];
    const said = (await feed(name, workspace, script, env, bundle, 'updating the copy of the repo')).trim();
    return said === 'forwarded' || said === 'adopted' ? said : 'fetched';
  }

  // The start of a script that looks at a workspace's repo without trusting it. The repo is the
  // agent's, so its config is never used: a git folder of our own borrows its objects and looks at
  // its files, and no program a config or attribute names can run. It ends 3 when there is no repo
  // yet and 4 when the commit to measure from is not in it. That commit is `BASE`, or `NEXT` (a
  // newer commit of the user's branch, given to the workspace since) once the work builds on it.
  // `DIR` is where the repo is in the workspace.
  const OWN_GIT = `cd "/workspace/$DIR" && [ -d .git ] || exit 3
export HOME=/tmp GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
[ -n "$BASE" ] || BASE=$(git --git-dir=.git rev-parse --verify -q "refs/remotes/origin/$BRANCH^{commit}") || exit 3
at=$(git --git-dir=.git rev-parse --verify -q 'HEAD^{commit}')
format=sha1; grep -qi 'objectformat *= *sha256' .git/config && format=sha256
git init -q --object-format=$format /tmp/own && echo "$PWD/.git/objects" > /tmp/own/.git/objects/info/alternates || exit 1
export GIT_DIR=/tmp/own/.git GIT_WORK_TREE="$PWD"
git cat-file -e "$BASE^{commit}" 2>/dev/null || exit 4
[ -z "$NEXT" ] || [ -z "$at" ] || ! git merge-base --is-ancestor "$NEXT" "$at" 2>/dev/null || BASE=$NEXT`;

  // What those scripts are told: where the thread started, and what it was given since.
  const measured = (base: string | null, branch: string, next?: string | null, dir = '') => [
    `BASE=${base ?? ''}`,
    `BRANCH=${branch}`,
    `NEXT=${next ?? ''}`,
    `DIR=${dir}`,
  ];

  // The messages of the commits made in a workspace since the commit `base`, oldest first: at most
  // the 20 newest. Of a single commit the whole message, of several their first lines. None when
  // there is no repo or no such commit.
  async function commits(
    workspace: string,
    base: string | null,
    branch: string,
    next?: string | null,
    dir = '',
  ) {
    const script = `${OWN_GIT}
[ -n "$at" ] || exit 0; head=$at
format=%s; [ "$(git rev-list --count -n 2 "$BASE..$head")" != 1 ] || format=%B
git log -n 20 --reverse --format=$format%x00 "$BASE..$head" | head -c 20000`;
    const container = await docker.createContainer({
      Image: await ensureImage(),
      Labels: labels,
      User: 'agent',
      Entrypoint: ['sh', '-c', script],
      Env: measured(base, branch, next, dir),
      HostConfig: {
        ...LOCKED,
        Binds: [`${workspace}:/workspace:ro`],
        NetworkMode: 'none',
        Tmpfs: { '/tmp': 'rw,size=64m' },
      },
    });
    try {
      await container.start();
      const status = (await container.wait()).StatusCode as number;
      if (status !== 0) return [];
      const { output } = await written(container);
      return output
        .toString()
        .split('\0')
        .map((message) => message.trim())
        .filter(Boolean);
    } finally {
      await container.remove({ force: true });
    }
  }

  // Writes everything a workspace changed since the commit `base` as one commit on top of it, in a
  // git bundle at the path `to`: the same changes `diff` shows. The bundle's one branch is `out`.
  // `status` 6: nothing changed. `big`: the bundle would have been larger than `limit` bytes.
  async function pack(
    workspace: string,
    base: string | null,
    branch: string,
    commit: { name: string; email: string; message: string },
    to: string,
    limit: number,
    next?: string | null,
    dir = '',
  ) {
    const script = `${OWN_GIT}
git read-tree "$BASE" && git add -A -- . ':(exclude)attachments' >/dev/null || exit 1
tree=$(git write-tree) || exit 1
[ "$tree" != "$(git rev-parse "$BASE^{tree}")" ] || exit 6
made=$(printf '%s\\n' "$MESSAGE" | git commit-tree "$tree" -p "$BASE") || exit 1
git update-ref refs/heads/out "$made" && git bundle create -q - refs/heads/out "^$BASE"`;
    const container = await docker.createContainer({
      Image: await ensureImage(),
      Labels: labels,
      User: 'agent',
      Entrypoint: ['sh', '-c', script],
      Env: [
        ...measured(base, branch, next, dir),
        `MESSAGE=${commit.message}`,
        ...['AUTHOR', 'COMMITTER'].flatMap((who) => [
          `GIT_${who}_NAME=${commit.name}`,
          `GIT_${who}_EMAIL=${commit.email}`,
        ]),
      ],
      AttachStdout: true,
      AttachStderr: true,
      HostConfig: {
        ...LOCKED,
        Binds: [`${workspace}:/workspace:ro`],
        NetworkMode: 'none',
        // Room for a copy of every file that changed.
        Tmpfs: { '/tmp': 'rw,size=1g' },
      },
    });
    try {
      const stream = await container.attach({ stream: true, stdout: true, stderr: true });
      let size = 0;
      let big = false;
      const errors: Buffer[] = [];
      const output = new PassThrough();
      const error = new PassThrough().on('data', (chunk) => errors.push(chunk));
      docker.modem.demuxStream(stream, output, error);
      stream.on('end', () => output.end()).on('close', () => output.end());
      const limited = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          if (size <= limit) return done(null, chunk);
          if (!big) container.kill().catch(() => {});
          big = true;
          done();
        },
      });
      // A file that cannot be written ends the helper, which would otherwise wait to be read.
      const saved = pipeline(output, limited, createWriteStream(to, { mode: 0o600 })).then(
        () => undefined,
        (failure: Error) => {
          container.kill().catch(() => {});
          return failure;
        },
      );
      await container.start();
      const status = (await container.wait()).StatusCode as number;
      const unsaved = await saved;
      if (unsaved) throw new Error(`writing the packed changes failed: ${unsaved.message}`);
      return { status, big, error: Buffer.concat(errors).toString().slice(-300) };
    } finally {
      await container.remove({ force: true });
    }
  }

  // What a workspace's files differ by from the commit `base`, as `git diff` prints it: committed,
  // uncommitted and new files alike, without `attachments`. Without `base`, the clone's own note of
  // where `branch` started is used. At most `limit` bytes are returned, ending on a whole line.
  // Nothing is copied: files are listed in our index and read where they are, whatever their size.
  async function diff(
    workspace: string,
    base: string | null,
    branch: string,
    limit: number,
    next?: string | null,
    dir = '',
  ) {
    const script = `${OWN_GIT}
git read-tree "$BASE" && git add -N -- . ':(exclude)attachments' >/dev/null || exit 1
{ git -c core.quotePath=false diff --no-color --no-ext-diff --no-textconv -M "$BASE" -- . ':(exclude)attachments'; echo $? > /tmp/status; } | head -c ${limit + 1}
# 141: the diff was longer than is read, and git was stopped there.
case "$(cat /tmp/status)" in 0|141) exit 0 ;; *) exit 1 ;; esac`;
    const container = await docker.createContainer({
      Image: await ensureImage(),
      Labels: labels,
      User: 'agent',
      Entrypoint: ['sh', '-c', script],
      Env: measured(base, branch, next, dir),
      HostConfig: {
        ...LOCKED,
        Binds: [`${workspace}:/workspace:ro`],
        NetworkMode: 'none',
        Tmpfs: { '/tmp': 'rw,size=256m' },
      },
    });
    try {
      await container.start();
      const status = (await container.wait()).StatusCode as number;
      const { output, error } = await written(container);
      const truncated = output.length > limit;
      const kept = truncated ? output.subarray(0, output.lastIndexOf(10, limit - 1) + 1) : output;
      return { status, output: kept.toString(), truncated, error: error.slice(-300) };
    } finally {
      await container.remove({ force: true });
    }
  }

  // Writes files into the workspace's `attachments` folder. `name` must already be a plain file name.
  // The helper is told each file's size and name on a line, followed by exactly that many bytes.
  // The workspace is the agent's or a repo's, so a link in the way is replaced, never written through.
  async function attach(
    name: string,
    workspace: string,
    files: { name: string; size: number; open: () => Readable }[],
  ) {
    const script = `cd /workspace || exit 1
[ -L attachments ] && { echo "attachments is a link, not a folder"; exit 1; }
mkdir -p attachments && cd attachments || exit 1
while IFS= read -r line; do
  name=\${line#* }
  rm -f "./$name" && head -c "\${line%% *}" > "./$name" || exit 1
done`;
    const input = () =>
      Readable.from(
        (async function* () {
          for (const file of files) {
            yield Buffer.from(`${file.size} ${file.name}\n`);
            yield* file.open();
          }
        })(),
      );
    await feed(name, workspace, script, [], input, 'copying the attached files');
  }

  // A sandbox goes together with its browser.
  const remove = async (name: string) => {
    await Promise.all([drop(name), endBrowser(browserOf(name))]);
  };

  // Gives the browser a moment to write down what it remembers.
  async function endBrowser(name: string) {
    await docker
      .getContainer(name)
      .stop({ t: 3 })
      .catch(() => {});
    await drop(name);
  }

  async function drop(name: string) {
    await docker
      .getContainer(name)
      .remove({ force: true })
      .catch((error) => {
        // Gone already, or on its way out because someone else removed it.
        const going = error.statusCode === 409 && /already in progress/.test(error.message);
        if (error.statusCode !== 404 && !going) throw error;
      });
  }

  async function removeVolume(name: string) {
    await docker
      .getVolume(name)
      .remove()
      .catch((error) => {
        if (error.statusCode !== 404) throw error;
      });
  }

  // Thread sandboxes don't outlive the server: their sessions live in its memory.
  async function removeThreadContainers() {
    const found = await docker.listContainers({
      all: true,
      filters: { label: [`frencrew.prefix=${prefix}`, THREAD_LABEL] },
    });
    await Promise.all(found.map((c) => (c.Names[0]?.endsWith('-browser') ? endBrowser(c.Id) : drop(c.Id))));
  }

  // Starts a process as agent. `output` is stdout and stderr together, unless `stderr` is given.
  async function spawn(name: string, cmd: string[], stderr?: Writable, user = 'agent') {
    const exec = await docker.getContainer(name).exec({
      Cmd: cmd,
      User: user,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await exec.start({ hijack: true, stdin: true });
    const output = new PassThrough();
    docker.modem.demuxStream(stream, output, stderr ?? output);
    const exited = new Promise<number>((resolve) =>
      stream.on('end', async () => {
        output.end();
        // The container may be gone by now, which is an exit too.
        resolve((await exec.inspect().catch(() => null))?.ExitCode ?? -1);
      }),
    );
    return { stdin: stream, output, exited };
  }

  // Runs a command on a terminal of its own, as agent. What it prints comes back as it is, unsplit.
  async function pty(name: string, cmd: string[], size: { cols: number; rows: number }) {
    const exec = await docker.getContainer(name).exec({
      Cmd: cmd,
      User: 'agent',
      Env: ['TERM=xterm-256color'],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
    });
    const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
    const resize = (cols: number, rows: number) => exec.resize({ w: cols, h: rows }).catch(() => {});
    await resize(size.cols, size.rows);
    return { stream, resize };
  }

  // A view of the sandbox's browser: pictures and the page's state come out, and actions go in.
  // Ending what goes in ends the view.
  const viewBrowser = (name: string) =>
    spawn(
      browserOf(name),
      ['node', '/usr/local/bin/view.mjs', String(BROWSER_PORT)],
      new PassThrough().resume(),
      'browser',
    );

  // Starts `cmd` on the container's terminal, in the workspace.
  async function startTerminal(name: string, cmd: string[], size: { cols: number; rows: number }) {
    const started = await exec(name, [
      ...TMUX,
      'start-server',
      ';',
      ...['set-option', '-g', 'status', 'off', ';'],
      ...['set-option', '-sg', 'escape-time', '0', ';'],
      ...['set-option', '-g', 'default-terminal', 'screen-256color', ';'],
      ...['new-session', '-d', '-s', TERMINAL, '-x', `${size.cols}`, '-y', `${size.rows}`],
      ...['-c', '/workspace', ...cmd],
    ]);
    if (started.code !== 0) throw new Error(`the terminal did not start: ${started.output.slice(-300)}`);
  }

  // One more view of the terminal. Closing the stream does not end a view inside the container,
  // so `leave` detaches it there, by the terminal device it noted when it started.
  async function viewTerminal(name: string, size: { cols: number; rows: number }) {
    const note = `/tmp/view-${randomUUID()}`;
    const tmux = TMUX.join(' ');
    const view = await pty(
      name,
      ['sh', '-c', `tty > ${note} && exec ${tmux} attach-session -t ${TERMINAL}`],
      size,
    );
    const leave = async () => {
      view.stream.destroy();
      await exec(name, ['sh', '-c', `${tmux} detach-client -t "$(cat ${note})"; rm -f ${note}`]).catch(
        () => {},
      );
    };
    return { ...view, leave };
  }

  // False once the program on the terminal has exited, or the container is gone.
  const terminalRuns = (name: string) =>
    exec(name, [...TMUX, 'has-session', '-t', TERMINAL]).then(
      (asked) => asked.code === 0,
      () => false,
    );

  const endTerminal = (name: string) =>
    exec(name, [...TMUX, 'kill-session', '-t', TERMINAL]).then(
      () => {},
      () => {},
    );

  async function exec(name: string, cmd: string[]) {
    const process = await spawn(name, cmd);
    let output = '';
    process.output.on('data', (d) => (output += d));
    const code = await process.exited;
    return { code, output };
  }

  // Newest wins, per file, between the login volume and a home volume. The CLIs renew their
  // credentials in place and each renewal ends the old one, so a home's newer copy must get back.
  // The server never reads the files. Returns true when the login volume was updated.
  // A home holds the login of the CLI that runs there and not the other's, which its agent could read.
  async function syncLogin(home: string, cli: Cli) {
    const script = LOGIN_FILES.map(({ file, back, cli: owner }) => {
      const login = `/login/${file}`;
      const mine = `/home/agent/${file}`;
      if (owner !== cli) return `rm -f "${mine}"`;
      const copyIn = `if [ -f "${login}" ] && { [ ! -f "${mine}" ] || [ "${login}" -nt "${mine}" ]; }; then mkdir -p "$(dirname "${mine}")" && cp -p "${login}" "${mine}" || exit 1`;
      const copyBack = `elif [ -f "${login}" ] && [ "${mine}" -nt "${login}" ]; then cp -p "${mine}" "${login}.new" && mv "${login}.new" "${login}" && back=10 || exit 1`;
      return `${copyIn}\n${back ? `${copyBack}\n` : ''}fi`;
    }).join('\n');
    const status = await helper({
      Entrypoint: ['sh', '-c', `back=0\n${script}\nexit $back`],
      HostConfig: {
        Binds: [`${loginVolume}:/login`, `${home}:/home/agent`],
        ...LOCKED,
        NetworkMode: 'none',
      },
    });
    if (status !== 0 && status !== 10) throw new Error('copying the login failed');
    return status === 10;
  }

  return {
    get image() {
      return image;
    },
    versions: () => ({ installed, previous: history.at(-1) ?? null }),
    update,
    rollback,
    tools: () => added,
    hasBrowser,
    setTools,
    weigh,
    network,
    offline,
    loginVolume,
    gateway,
    imageState: () => imageState,
    ensureImage,
    create,
    start,
    ensureProxy,
    seed,
    sync,
    diff,
    commits,
    pack,
    attach,
    remove,
    removeVolume,
    removeThreadContainers,
    spawn,
    exec,
    startTerminal,
    viewTerminal,
    viewBrowser,
    terminalRuns,
    endTerminal,
    syncLogin,
  };
}
