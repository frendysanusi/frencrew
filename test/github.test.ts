import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { createGitHub, GitHubError, parseGitHubLogin } from '../src/server/github.ts';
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

const LOGIN = 'gho_'.padEnd(40, 'x');
const NONE = { connected: false, pulls: [], issues: [], totals: { pulls: 0, issues: 0 } };
const node = (number: number, more: object = {}) => ({
  number,
  title: `Title ${number}`,
  url: `https://github.com/Acme/App/issues/${number}`,
  bodyText: 'What to do.',
  updatedAt: '2027-01-01T09:05:51Z',
  repository: { nameWithOwner: 'Acme/App' },
  author: { login: 'dev' },
  ...more,
});
const PULL = node(7, { headRefName: 'fix-login', isDraft: true, isCrossRepository: false });
const ANSWER = {
  data: { pulls: { issueCount: 1, nodes: [PULL] }, issues: { issueCount: 40, nodes: [node(3), {}, null] } },
};

// Stands in for GitHub: answers every request with what the test set, and keeps what was asked.
function fakeGitHub(status = 200, body: unknown = ANSWER) {
  const asked: { url: string; init: RequestInit }[] = [];
  const answer = { status, body };
  const fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as typeof globalThis.fetch;
  return { fetch, asked, answer };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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

  it('asks GitHub what waits for the user, and names the project of each repo', async () => {
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const hub = fakeGitHub();
    const github = createGitHub(fake.sb, 'test', {
      fetch: hub.fetch,
      repos: async () => new Map([['acme/app', { projectId: 'p1', dir: 'api' }]]),
    });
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
    const res = await app.request(`http://${HOST}/api/plugins/github/waiting`, {
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}` },
    });
    const issue = {
      repo: 'Acme/App',
      number: 3,
      title: 'Title 3',
      url: 'https://github.com/Acme/App/issues/3',
      body: 'What to do.',
      author: 'dev',
      updatedAt: Date.parse('2027-01-01T09:05:51Z'),
      projectId: 'p1',
      dir: 'api',
    };
    expect(await res.json()).toEqual({
      connected: true,
      pulls: [
        {
          ...issue,
          number: 7,
          title: 'Title 7',
          url: PULL.url,
          pull: { branch: 'fix-login', draft: true, fork: false },
        },
      ],
      issues: [issue],
      // GitHub has more issues than it was asked for.
      totals: { pulls: 1, issues: 40 },
    });
    // One request, to GitHub only, with the token in its header.
    expect(hub.asked).toHaveLength(1);
    expect(hub.asked[0]?.url).toBe('https://api.github.com/graphql');
    expect(hub.asked[0]?.init.headers).toMatchObject({ authorization: `bearer ${LOGIN}` });
    const { query } = JSON.parse(hub.asked[0]?.init.body as string);
    expect(query).toContain('is:open is:pr review-requested:@me archived:false');
    expect(query).toContain('is:open is:issue assignee:@me archived:false');
  });

  it('cuts a long text, and leaves out a repo that is no project', async () => {
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const long = node(1, { bodyText: 'x'.repeat(5000), author: null });
    const hub = fakeGitHub(200, { data: { pulls: { nodes: [] }, issues: { nodes: [long] } } });
    const { issues } = await createGitHub(fake.sb, 'test', {
      fetch: hub.fetch,
      repos: async () => new Map(),
    }).waiting();
    expect(issues[0]?.body).toHaveLength(4000);
    expect(issues[0]).toMatchObject({ author: 'ghost' });
    expect(issues[0]).not.toHaveProperty('projectId');
    expect(issues[0]).not.toHaveProperty('pull');
  });

  it('asks GitHub nothing when nobody is signed in', async () => {
    const hub = fakeGitHub();
    const github = createGitHub(fakeSandboxes().sb, 'test', { fetch: hub.fetch });
    expect(await github.waiting()).toEqual(NONE);
    expect(hub.asked).toHaveLength(0);
  });

  it('counts a token that GitHub no longer takes as signed out', async () => {
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const hub = fakeGitHub(401, { message: 'Bad credentials' });
    const github = createGitHub(fake.sb, 'test', { fetch: hub.fetch });
    expect(await github.waiting()).toEqual(NONE);
    // Settings says the same, and neither the login nor GitHub is asked again for a while.
    expect(await github.status()).toEqual({ connected: false });
    expect(await github.token()).toBeNull();
    await github.waiting();
    expect(fake.state.reads).toBe(1);
    expect(hub.asked).toHaveLength(1);
  });

  it('asks GitHub again only after two minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const hub = fakeGitHub();
    const github = createGitHub(fake.sb, 'test', { fetch: hub.fetch });
    await github.waiting();
    vi.setSystemTime(Date.now() + 119_000);
    hub.answer.body = { data: { pulls: { nodes: [] }, issues: { nodes: [] } } };
    expect((await github.waiting()).pulls).toHaveLength(1);
    expect(hub.asked).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1000);
    expect((await github.waiting()).pulls).toHaveLength(0);
    expect(hub.asked).toHaveLength(2);
    // A failure is not kept: the next time, GitHub is asked again.
    vi.setSystemTime(Date.now() + 120_000);
    hub.answer.status = 500;
    await expect(github.waiting()).rejects.toThrow(GitHubError);
    hub.answer.status = 200;
    expect((await github.waiting()).connected).toBe(true);
    expect(hub.asked).toHaveLength(4);
  });

  it('asks GitHub once for two pages that ask at the same time', async () => {
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const hub = fakeGitHub();
    const github = createGitHub(fake.sb, 'test', { fetch: hub.fetch });
    const [one, two] = await Promise.all([github.waiting(), github.waiting()]);
    expect(hub.asked).toHaveLength(1);
    expect(one).toEqual(two);
  });

  it('answers with nothing when the user signs out while it is asked', async () => {
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const hub = fakeGitHub();
    let found = (_: Map<string, { projectId: string; dir: string }>) => {};
    const repos = () => new Promise<Map<string, { projectId: string; dir: string }>>((r) => (found = r));
    const github = createGitHub(fake.sb, 'test', { fetch: hub.fetch, repos });
    const answer = github.waiting();
    await vi.waitFor(() => expect(hub.asked).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    await github.signOut();
    found(new Map());
    expect(await answer).toEqual(NONE);
  });

  it('never puts the token in an error or in the log', async () => {
    const fake = fakeSandboxes();
    fake.state.login = LOGIN;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hub = fakeGitHub(500, { message: `no: bearer ${LOGIN}` });
    const failing = (async () => {
      throw new Error(`fetch failed with authorization: bearer ${LOGIN}`);
    }) as typeof globalThis.fetch;
    for (const fetch of [hub.fetch, failing]) {
      const github = createGitHub(fake.sb, 'test', { fetch });
      const error = await github.waiting().catch((e: Error) => e);
      expect(error).toBeInstanceOf(GitHubError);
      expect((error as Error).message).not.toContain(LOGIN);
      // The route says it in the same words.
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
      const res = await app.request(`http://${HOST}/api/plugins/github/waiting`, {
        headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}` },
      });
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: (error as Error).message });
    }
    expect(logged).not.toHaveBeenCalled();
  });
});
