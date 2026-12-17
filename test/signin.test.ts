import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import type { Sandboxes } from '../src/server/sandbox.ts';
import { createApp } from '../src/server/server.ts';
import { createSignIn, parseLogin } from '../src/server/signin.ts';

// Shapes copied from the real CLIs' output, with made-up links and codes.
const CLAUDE_OUTPUT =
  "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?code=true&state=fake\nPaste code here if prompted > ";
const CODEX_OUTPUT =
  '\nWelcome to Codex [v\u001b[90m0.172.0\u001b[0m]\n\n1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mABCD-12345\u001b[0m\n';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';

function fakeSandboxes(opts: { image?: 'ready' | 'building'; statusOutput?: string } = {}) {
  const stdin = new PassThrough();
  let typed = '';
  stdin.on('data', (d) => (typed += d));
  let finish: (code: number) => void = () => {};
  const containers = new Set<string>();
  const sb = {
    loginVolume: 'test-login',
    imageState: () => opts.image ?? 'ready',
    ensureImage: async () => 'img',
    create: async (name: string) => {
      if (containers.has(name)) throw new Error('name in use');
      containers.add(name);
    },
    start: async () => {},
    remove: async (name: string) => {
      containers.delete(name);
    },
    exec: async () => ({ code: 0, output: opts.statusOutput ?? '' }),
    spawn: async (_name: string, cmd: string[]) => {
      const output = new PassThrough();
      setTimeout(() => output.write(cmd[0] === 'claude' ? CLAUDE_OUTPUT : CODEX_OUTPUT), 5);
      return { stdin, output, exited: new Promise<number>((r) => (finish = r)) };
    },
  } as unknown as Sandboxes;
  return { sb, typed: () => typed, finish: (code: number) => finish(code) };
}

function client(sb: Sandboxes) {
  const app = createApp(TOKEN, null, createSignIn(sb, 'test'));
  return (method: string, path: string, body?: unknown) =>
    app.request(`http://${HOST}${path}`, {
      method,
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe('parseLogin', () => {
  it('finds the Claude link once it asks for the code', () => {
    expect(parseLogin('claude', CLAUDE_OUTPUT)).toEqual({
      url: 'https://claude.ai/oauth/authorize?code=true&state=fake',
    });
    expect(parseLogin('claude', CLAUDE_OUTPUT.split('Paste')[0] ?? '')).toBeNull();
  });

  it('finds the Codex link and one-time code through the colors', () => {
    expect(parseLogin('codex', CODEX_OUTPUT)).toEqual({
      url: 'https://auth.openai.com/codex/device',
      code: 'ABCD-12345',
    });
  });
});

describe('sign-in API', () => {
  it('starts Codex and returns the link and code', async () => {
    const res = await client(fakeSandboxes().sb)('POST', '/api/signin/codex');
    expect(await res.json()).toEqual({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-12345' });
  });

  it('relays the Claude code to the CLI and never echoes it', async () => {
    const fake = fakeSandboxes({ statusOutput: '{"loggedIn":true,"email":"person@example.com"}' });
    const call = client(fake.sb);
    expect((await call('POST', '/api/signin/claude')).status).toBe(200);
    const sent = await call('POST', '/api/signin/claude/code', { code: ' SECRET-CODE ' });
    expect(sent.status).toBe(204);
    expect(fake.typed()).toBe('SECRET-CODE\n');
    fake.finish(0);
    await new Promise((r) => setTimeout(r, 5));
    const status = await (await call('GET', '/api/signin')).text();
    expect(JSON.parse(status)).toEqual({
      image: 'ready',
      claude: true,
      codex: true,
      signingIn: { claude: 'done' },
    });
    expect(status).not.toContain('SECRET-CODE');
    expect(status).not.toContain('person@example.com');
  });

  it('reports the image build without checking logins', async () => {
    const res = await client(fakeSandboxes({ image: 'building' }).sb)('GET', '/api/signin');
    expect(await res.json()).toEqual({ image: 'building', claude: false, codex: false, signingIn: {} });
  });

  it('takes starts for the same CLI one at a time', async () => {
    const call = client(fakeSandboxes().sb);
    const [, second] = await Promise.all([
      call('POST', '/api/signin/codex'),
      call('POST', '/api/signin/codex'),
    ]);
    expect(second.status).toBe(200);
  });

  it('survives Docker failing to remove a finished sign-in', async () => {
    const fake = fakeSandboxes();
    const call = client(fake.sb);
    await call('POST', '/api/signin/codex');
    const { remove } = fake.sb;
    fake.sb.remove = async () => {
      throw new Error('docker is down');
    };
    fake.finish(0);
    await new Promise((r) => setTimeout(r, 5));
    fake.sb.remove = remove;
    expect((await (await call('GET', '/api/signin')).json()).signingIn).toEqual({ codex: 'done' });
  });

  it('rejects unknown CLIs, empty codes and codes with no sign-in waiting', async () => {
    const call = client(fakeSandboxes().sb);
    expect((await call('POST', '/api/signin/gemini')).status).toBe(404);
    expect((await call('POST', '/api/signin/claude/code', { code: ' ' })).status).toBe(400);
    expect((await call('POST', '/api/signin/claude/code', { code: 'x' })).status).toBe(409);
  });
});
