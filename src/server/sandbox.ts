import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import Docker from 'dockerode';

const SANDBOX_DIR = fileURLToPath(new URL('../../sandbox', import.meta.url));
const SKILLS_DIR = fileURLToPath(new URL('../../skills', import.meta.url));
const IMAGE_FILES = ['Dockerfile', 'entrypoint.sh', 'firewall.sh'];
const IMAGE_REPO = 'frencrew-sandbox';
const LOGIN_FILES = ['.claude.json', '.claude/.credentials.json', '.codex/auth.json'];

export type Sandboxes = ReturnType<typeof createSandboxes>;

export function createSandboxes(prefix: string, docker = new Docker()) {
  const network = `${prefix}-open`;
  const loginVolume = `${prefix}-login`;
  const labels = { 'frencrew.prefix': prefix };
  const hash = createHash('sha256');
  for (const file of IMAGE_FILES) hash.update(readFileSync(join(SANDBOX_DIR, file)));
  const image = `${IMAGE_REPO}:${hash.digest('hex').slice(0, 12)}`;
  let building: Promise<string> | undefined;
  let imageState: 'missing' | 'building' | 'ready' | 'failed' = 'missing';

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
    const stream = await docker.buildImage({ context: SANDBOX_DIR, src: IMAGE_FILES }, { t: image });
    await new Promise<void>((resolve, reject) =>
      docker.modem.followProgress(stream, (error: Error | null, output: { error?: string }[]) => {
        const failed = error?.message ?? output.find((o) => o.error)?.error;
        failed ? reject(new Error(failed)) : resolve();
      }),
    );
    for (const old of existing.flatMap((i) => i.RepoTags ?? []).filter((t) => t !== image)) {
      await docker
        .getImage(old)
        .remove()
        .catch(() => {});
    }
    return image;
  }

  async function ensureNetwork() {
    const found = await docker.listNetworks({ filters: { name: [network] } });
    if (!found.some((n) => n.Name === network)) {
      await docker.createNetwork({ Name: network, Driver: 'bridge', Labels: labels });
    }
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

  async function create(name: string, volumes: { home: string; workspace?: string }) {
    await ensureNetwork();
    const binds = [`${volumes.home}:/home/agent`, `${SKILLS_DIR}:/skills:ro`];
    if (volumes.workspace) binds.push(`${volumes.workspace}:/workspace`);
    await docker.createContainer({
      name,
      Image: await ensureImage(),
      Labels: labels,
      HostConfig: {
        Binds: binds,
        NetworkMode: network,
        ReadonlyRootfs: true,
        Tmpfs: { '/tmp': 'rw,exec,nosuid,size=512m' },
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        Memory: 2 ** 30,
        NanoCpus: 2e9,
        PidsLimit: 256,
      },
    });
  }

  async function gateway() {
    const ip = (await docker.getNetwork(network).inspect()).IPAM?.Config?.[0]?.Gateway;
    if (!ip) throw new Error(`network ${network} has no gateway`);
    return ip;
  }

  // Starts the sandbox, then a short-lived helper with NET_ADMIN applies the firewall to its network.
  async function start(name: string) {
    await docker.getContainer(name).start();
    const status = await helper({
      User: 'root',
      Entrypoint: ['firewall.sh'],
      Cmd: [await gateway()],
      HostConfig: {
        NetworkMode: `container:${name}`,
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        CapAdd: ['NET_ADMIN'],
        SecurityOpt: ['no-new-privileges'],
      },
    });
    if (status !== 0) {
      await remove(name);
      throw new Error(`firewall setup failed for ${name}`);
    }
  }

  async function remove(name: string) {
    await docker
      .getContainer(name)
      .remove({ force: true })
      .catch((error) => {
        if (error.statusCode !== 404) throw error;
      });
  }

  // Starts a process as agent. Output is stdout and stderr together.
  async function spawn(name: string, cmd: string[]) {
    const exec = await docker.getContainer(name).exec({
      Cmd: cmd,
      User: 'agent',
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await exec.start({ hijack: true, stdin: true });
    const output = new PassThrough();
    docker.modem.demuxStream(stream, output, output);
    const exited = new Promise<number>((resolve) =>
      stream.on('end', async () => {
        output.end();
        resolve((await exec.inspect()).ExitCode ?? -1);
      }),
    );
    return { stdin: stream, output, exited };
  }

  async function exec(name: string, cmd: string[]) {
    const process = await spawn(name, cmd);
    let output = '';
    process.output.on('data', (d) => (output += d));
    const code = await process.exited;
    return { code, output };
  }

  // Copies the login files into a home volume. The server never reads them.
  async function copyLoginIn(home: string) {
    const script = LOGIN_FILES.map(
      (f) =>
        `if [ -f "/login/${f}" ]; then mkdir -p "$(dirname "/home/agent/${f}")" && cp -p "/login/${f}" "/home/agent/${f}"; fi`,
    ).join('\n');
    const status = await helper({
      Entrypoint: ['sh', '-c', script],
      HostConfig: {
        Binds: [`${loginVolume}:/login:ro`, `${home}:/home/agent`],
        NetworkMode: 'none',
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
      },
    });
    if (status !== 0) throw new Error('copying the login failed');
  }

  return {
    image,
    network,
    loginVolume,
    gateway,
    imageState: () => imageState,
    ensureImage,
    create,
    start,
    remove,
    spawn,
    exec,
    copyLoginIn,
  };
}
