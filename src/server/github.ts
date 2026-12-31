import { Hono } from 'hono';
import type { GitHubStatus, SignInStart } from '../shared/types.ts';
import type { Sandboxes } from './sandbox.ts';

const HOST = 'github.com';
const LOGIN = ['gh', 'auth', 'login', '--hostname', HOST, '--git-protocol', 'https', '--web'];
const LINK_TIMEOUT_MS = 30_000;
// How long a token that was read is used before it is read again.
const TOKEN_MS = 10 * 60_000;

// What `gh auth login` prints once it waits for the browser: a code, and where to type it.
export function parseGitHubLogin(output: string): SignInStart | null {
  const code = output.match(/one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
  const url = output.match(/https:\/\/\S+/)?.[0];
  return code && url ? { url, code } : null;
}

// The GitHub plugin: a sign-in of frencrew's own, for repos that are cloned from GitHub. The
// user signs in through GitHub's own CLI, in a sandbox, and the login is kept in a Docker volume
// that no conversation's sandbox is given. Without it, git's sign-in on this computer is used.
export function createGitHub(
  sb: Pick<Sandboxes, 'create' | 'start' | 'spawn' | 'exec' | 'remove' | 'removeVolume' | 'imageState'>,
  prefix: string,
) {
  const volume = `${prefix}-github`;
  const signin = `${prefix}-github-signin`;
  const reader = `${prefix}-github-token`;
  let session: { state: 'waiting' | 'done' | 'failed' } | undefined;
  let token: { value: string | null; at: number } | undefined;
  // One container at a time reads the login.
  let reading: Promise<string | null> | undefined;

  // The login's token, or null when nobody is signed in. Kept in memory only, and handed to git
  // on this computer for the one command that needs it.
  async function read(): Promise<string | null> {
    if (token && Date.now() - token.at < TOKEN_MS) return token.value;
    // Nothing can be read before the sandbox image is there, and nothing waits for it.
    if (sb.imageState() !== 'ready') return null;
    reading ??= (async () => {
      await sb.remove(reader);
      await sb.create(reader, { home: volume });
      try {
        await sb.start(reader);
        const { code, output } = await sb.exec(reader, ['gh', 'auth', 'token', '--hostname', HOST]);
        const value = code === 0 && /^\S{20,}$/.test(output.trim()) ? output.trim() : null;
        token = { value, at: Date.now() };
        return value;
      } finally {
        await sb.remove(reader).catch(() => {});
      }
    })().finally(() => {
      reading = undefined;
    });
    return reading;
  }

  async function start(): Promise<SignInStart> {
    await cancel();
    await sb.create(signin, { home: volume });
    await sb.start(signin);
    const login = await sb.spawn(signin, LOGIN);
    const mine = { state: 'waiting' as 'waiting' | 'done' | 'failed' };
    session = mine;
    login.exited.then(async (code) => {
      mine.state = code === 0 ? 'done' : 'failed';
      token = undefined;
      if (session === mine) await sb.remove(signin).catch(() => {});
    });
    return new Promise((resolve, reject) => {
      let output = '';
      const fail = () => reject(new Error('GitHub did not show a sign-in code.'));
      const timer = setTimeout(() => {
        if (session === mine) cancel().catch(() => {});
        fail();
      }, LINK_TIMEOUT_MS);
      login.exited.then(() => {
        clearTimeout(timer);
        fail();
      });
      login.output.on('data', (chunk) => {
        output += chunk;
        const parsed = parseGitHubLogin(output);
        if (!parsed) return;
        clearTimeout(timer);
        resolve(parsed);
      });
    });
  }

  async function cancel() {
    session = undefined;
    await sb.remove(signin);
  }

  // Forgets the login on this computer. The volume goes, and with it the token.
  async function signOut() {
    await cancel();
    await sb.remove(reader);
    await sb.removeVolume(volume);
    token = undefined;
  }

  const status = async (): Promise<GitHubStatus> => ({
    connected: (await read()) !== null,
    ...(session && { signingIn: session.state }),
  });

  return { start, cancel, signOut, status, token: read };
}

export type GitHub = ReturnType<typeof createGitHub>;

export function gitHubRoutes(github: GitHub) {
  return new Hono()
    .onError((error, c) => {
      console.error(`github: ${error.message}`);
      return c.json({ error: 'Something went wrong. Check that Docker is running.' }, 500);
    })
    .get('/', async (c) => c.json(await github.status()))
    .post('/', async (c) => {
      try {
        return c.json(await github.start());
      } catch (error) {
        return c.json({ error: (error as Error).message }, 500);
      }
    })
    .delete('/signin', async (c) => {
      await github.cancel();
      return c.body(null, 204);
    })
    .delete('/', async (c) => {
      await github.signOut();
      return c.body(null, 204);
    });
}
