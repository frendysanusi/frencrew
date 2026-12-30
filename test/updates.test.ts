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

  it('reads the tested versions from the Dockerfile', () => {
    const { installed, tested } = createSandboxes('frencrew-test-none').versions();
    expect(readVersions(tested)).toEqual(tested);
    expect(installed).toEqual(tested);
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

  it('rebuilds with the tested versions on reset, one build at a time', async () => {
    let installed: Versions = { ...TESTED, CLAUDE_CODE: '2.1.9' };
    let finish = () => {};
    let changed = 0;
    const sb = {
      versions: () => ({ installed, tested: TESTED }),
      imageState: () => 'ready',
      setVersions: (chosen: Versions) =>
        new Promise<void>((done) => {
          finish = () => {
            installed = chosen;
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
    expect(((await (await call('GET')).json()) as SandboxVersions).installed.CLAUDE_CODE).toBe('2.1.9');

    const reset = await call('POST', '/reset');
    expect(reset.status).toBe(200);
    expect(((await reset.json()) as SandboxVersions).image).toBe('building');
    expect((await call('POST', '/reset')).status).toBe(409);
    finish();
    await new Promise((r) => setTimeout(r, 5));
    // The models are asked for again, as another CLI may offer others.
    expect(changed).toBe(1);
    expect(((await (await call('GET')).json()) as SandboxVersions).installed).toEqual(TESTED);
    expect((await call('POST', '/reset')).status).toBe(200);
  });
});
