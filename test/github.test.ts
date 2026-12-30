import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { createGitHub, parseGitHubLogin } from '../src/server/github.ts';
import type { Sandboxes } from '../src/server/sandbox.ts';
import { createApp } from '../src/server/server.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const PRINTED =
  '\n! First copy your one-time code: AB12-CD34\nOpen this URL to continue in your web browser: https://github.com/login/device\n';

// Stands in for Docker: `gh auth token` answers with what the login volume holds, and `gh auth
// login` prints its code and ends when the test says the browser part is done.
function fakeSandboxes(opts: { image?: string } = {}) {
  const state = { login: null as string | null, reads: 0, finish: (_code: number) => {} };
  const containers = new Map<string, string>();
  const removed: string[] = [];
  const sb = {
    imageState: () => opts.image ?? 'ready',
    create: async (name: string, volumes: { home: string }) => void containers.set(name, volumes.home),
    start: async () => {},
    remove: async (name: string) => void containers.delete(name),
    removeVolume: async (name: string) => {
      removed.push(name);
      state.login = null;
    },
    exec: async () => {
      state.reads++;
      return state.login ? { code: 0, output: `${state.login}\n` } : { code: 1, output: 'not logged in' };
    },
    spawn: async () => {
      const output = new PassThrough();
      setTimeout(() => output.write(PRINTED), 1);
      const exited = new Promise<number>((resolve) => {
        state.finish = (code) => {
          if (code === 0) state.login = 'gho_'.padEnd(40, 'x');
          resolve(code);
        };
      });
      return { stdin: new PassThrough(), output, exited };
    },
  } as unknown as Sandboxes;
  return { sb, state, containers, removed };
}

describe('GitHub plugin', () => {
  it('reads the code and the address that gh prints', () => {
    expect(parseGitHubLogin(PRINTED)).toEqual({ code: 'AB12-CD34', url: 'https://github.com/login/device' });
    expect(parseGitHubLogin('! First copy your one-time code: AB12-CD34\n')).toBeNull();
  });

  it('signs in through gh in a sandbox, and keeps the login in a volume of its own', async () => {
    const fake = fakeSandboxes();
    const github = createGitHub(fake.sb, 'test');
    const app = createApp(
      TOKEN,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      github,
    );
    const call = (method: string, path = '') =>
      app.request(`http://${HOST}/api/plugins/github${path}`, {
        method,
        headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}` },
      });
    expect(await (await call('GET')).json()).toEqual({ connected: false });
    expect(await github.token()).toBeNull();

    expect(await (await call('POST')).json()).toEqual({
      code: 'AB12-CD34',
      url: 'https://github.com/login/device',
    });
    // In the plugin's own volume, which no conversation's sandbox is given.
    expect(fake.containers.get('test-github-signin')).toBe('test-github');
    expect(await (await call('GET')).json()).toEqual({ connected: false, signingIn: 'waiting' });

    fake.state.finish(0);
    await new Promise((r) => setTimeout(r, 5));
    expect(await (await call('GET')).json()).toEqual({ connected: true, signingIn: 'done' });
    expect(fake.containers.size).toBe(0);
    // The token is read once, then kept in memory for a while.
    const reads = fake.state.reads;
    expect(await github.token()).toMatch(/^gho_x+$/);
    expect(await github.token()).toMatch(/^gho_x+$/);
    expect(fake.state.reads).toBe(reads);

    expect((await call('DELETE')).status).toBe(204);
    expect(fake.removed).toEqual(['test-github']);
    expect(await github.token()).toBeNull();
  });

  it('says a sign-in failed, and does not wait for an image that is not built', async () => {
    const fake = fakeSandboxes();
    const github = createGitHub(fake.sb, 'test');
    await github.start();
    fake.state.finish(1);
    await new Promise((r) => setTimeout(r, 5));
    expect(await github.status()).toEqual({ connected: false, signingIn: 'failed' });

    const building = fakeSandboxes({ image: 'building' });
    expect(await createGitHub(building.sb, 'test').token()).toBeNull();
    expect(building.state.reads).toBe(0);
  });
});
