import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { createSandboxes, readVersions, type Sandboxes } from '../src/server/sandbox.ts';
import { createApp } from '../src/server/server.ts';
import { latestVersions } from '../src/server/updates.ts';
import type { SandboxVersions, Versions } from '../src/shared/types.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const TESTED: Versions = { CLAUDE_CODE: '2.1.1', CLAUDE_ACP: '0.1.0', CODEX: '0.10.0', CODEX_ACP: '2.1.0' };

// What the npm registry answers for each package's newest release.
const npm = (releases: Record<string, object>) =>
  (async (url: string) => {
    const name = new URL(url).pathname.slice(1).replace(/\/latest$/, '');
    return releases[name]
      ? new Response(JSON.stringify(releases[name]))
      : new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
const RELEASES = {
  '@anthropic-ai/claude-code': { version: '2.1.9' },
  '@agentclientprotocol/claude-agent-acp': { version: '0.2.0' },
  '@agentclientprotocol/codex-acp': { version: '2.5.0', dependencies: { '@openai/codex': '^0.18.0' } },
};

describe('sandbox updates', () => {
  it('takes versions only as plain numbers, as they go into a command', () => {
    expect(readVersions(TESTED)).toEqual(TESTED);
    expect(readVersions({ ...TESTED, EXTRA: '1.0.0' })).toEqual(TESTED);
    for (const bad of ['latest', '1.0.0; rm -rf /', '1.0', '^1.0.0', 7, undefined]) {
      expect(readVersions({ ...TESTED, CODEX: bad })).toBeNull();
    }
    expect(readVersions(null)).toBeNull();
  });

  it('reads the versions to install from the Dockerfile, with nothing to roll back to at first', () => {
    const { installed, previous } = createSandboxes('frencrew-test-none').versions();
    expect(readVersions(installed)).toEqual(installed);
    expect(previous).toBeNull();
  });

  it('asks npm for the newest versions, with Codex as its adapter wants it', async () => {
    expect(await latestVersions(npm(RELEASES))).toEqual({
      CLAUDE_CODE: '2.1.9',
      CLAUDE_ACP: '0.2.0',
      CODEX: '0.18.0',
      CODEX_ACP: '2.5.0',
    });
    await expect(latestVersions(npm({}))).rejects.toThrow('npm answered 404');
    const odd = { ...RELEASES, '@anthropic-ai/claude-code': { version: 'next' } };
    await expect(latestVersions(npm(odd))).rejects.toThrow('did not name a version');
  });

  it('rolls back one update at a time, one build at a time', async () => {
    // Two updates were made: the first is what a rollback goes to, then the versions before it.
    const history: Versions[] = [TESTED, { ...TESTED, CLAUDE_CODE: '2.1.5' }];
    let installed: Versions = { ...TESTED, CLAUDE_CODE: '2.1.9' };
    let finish = () => {};
    let changed = 0;
    const sb = {
      versions: () => ({ installed, previous: history.at(-1) ?? null }),
      hasBrowser: () => false,
      imageState: () => 'ready',
      rollback: () =>
        new Promise<void>((done) => {
          finish = () => {
            installed = history.pop() as Versions;
            done();
          };
        }),
    } as unknown as Sandboxes;
    const threads = { loginChanged: () => void changed++ } as never;
    const app = createApp(TOKEN, null, undefined, threads, undefined, undefined, undefined, sb);
    const call = (method: string, path = '') =>
      app.request(`http://${HOST}/api/sandbox${path}`, {
        method,
        headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}` },
      });
    const now = async () => (await (await call('GET')).json()) as SandboxVersions;
    expect(await now()).toMatchObject({
      installed: { CLAUDE_CODE: '2.1.9' },
      previous: { CLAUDE_CODE: '2.1.5' },
    });

    const back = await call('POST', '/rollback');
    expect(back.status).toBe(200);
    expect(((await back.json()) as SandboxVersions).image).toBe('building');
    expect((await call('POST', '/rollback')).status).toBe(409);
    finish();
    await new Promise((r) => setTimeout(r, 5));
    // The models are asked for again, as another CLI may offer others.
    expect(changed).toBe(1);
    expect(await now()).toMatchObject({ installed: { CLAUDE_CODE: '2.1.5' }, previous: TESTED });

    // Again goes one further back, and then there is nothing earlier.
    expect((await call('POST', '/rollback')).status).toBe(200);
    finish();
    await new Promise((r) => setTimeout(r, 5));
    expect(await now()).toEqual({ installed: TESTED, previous: null, browser: false, image: 'ready' });
    expect((await call('POST', '/rollback')).status).toBe(409);
  });
});
