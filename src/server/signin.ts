import type { Writable } from 'node:stream';
import { Hono } from 'hono';
import type { Cli, SignInStart, SignInStatus } from '../shared/types.ts';
import type { Sandboxes } from './sandbox.ts';

const CODEX = ['codex', '-c', 'cli_auth_credentials_store=file'];
const LOGIN: Record<Cli, string[]> = {
  claude: ['claude', 'auth', 'login'],
  codex: [...CODEX, 'login', '--device-auth'],
};
const STATUS: Record<Cli, string[]> = {
  claude: ['claude', 'auth', 'status'],
  codex: [...CODEX, 'login', 'status'],
};
const LINK_TIMEOUT_MS = 30_000;

export function parseLogin(cli: Cli, output: string): SignInStart | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colors
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const url = text.match(/https:\/\/\S+/)?.[0];
  if (!url) return null;
  if (cli === 'claude') return text.includes('Paste code here') ? { url } : null;
  const code = text.match(/one-time code[\s\S]*?\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/)?.[1];
  return code ? { url, code } : null;
}

type Session = { state: 'waiting' | 'done' | 'failed'; stdin: Writable };

export function createSignIn(sb: Sandboxes, prefix: string, onSignedIn: () => void = () => {}) {
  const sessions = new Map<Cli, Session>();
  const container = (name: string) => `${prefix}-${name}`;
  // Logins only change when a sign-in finishes, so the check is cached until then.
  let logins: Promise<Pick<SignInStatus, 'claude' | 'codex'>> | undefined;
  // Two starts at once would both create the same container name, so they take turns.
  const turns = new Map<Cli, Promise<unknown>>();

  function launch(cli: Cli, name: string) {
    const run = (turns.get(cli) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await cancel(cli);
        await sb.create(name, { home: sb.loginVolume });
        await sb.start(name);
        return sb.spawn(name, LOGIN[cli]);
      });
    turns.set(cli, run);
    return run;
  }

  async function start(cli: Cli): Promise<SignInStart> {
    const name = container(`signin-${cli}`);
    const login = await launch(cli, name);
    const session: Session = { state: 'waiting', stdin: login.stdin };
    sessions.set(cli, session);
    const current = () => sessions.get(cli) === session;
    login.exited.then(async (code) => {
      session.state = code === 0 ? 'done' : 'failed';
      logins = undefined;
      if (code === 0) onSignedIn();
      // A cancelled session's container is already gone, and the name may belong to a newer one.
      if (current()) await sb.remove(name).catch(() => {});
    });

    return new Promise((resolve, reject) => {
      let output = '';
      const fail = () => reject(new Error('The CLI did not show a sign-in link.'));
      const timer = setTimeout(() => {
        if (current()) cancel(cli).catch(() => {});
        fail();
      }, LINK_TIMEOUT_MS);
      login.exited.then(() => {
        clearTimeout(timer);
        fail();
      });
      login.output.on('data', (chunk) => {
        output += chunk;
        const parsed = parseLogin(cli, output);
        if (parsed) {
          clearTimeout(timer);
          resolve(parsed);
        }
      });
    });
  }

  function submitCode(code: string): boolean {
    const session = sessions.get('claude');
    if (session?.state !== 'waiting') return false;
    session.stdin.write(`${code.trim()}\n`);
    return true;
  }

  async function cancel(cli: Cli) {
    sessions.delete(cli);
    await sb.remove(container(`signin-${cli}`));
  }

  async function status(): Promise<SignInStatus> {
    const signingIn = Object.fromEntries([...sessions].map(([cli, s]) => [cli, s.state]));
    if (sb.imageState() !== 'ready') {
      sb.ensureImage().catch(() => {});
      return { image: sb.imageState(), claude: false, codex: false, signingIn };
    }
    logins ??= checkLogins().catch((error) => {
      logins = undefined;
      throw error;
    });
    return { image: 'ready', ...(await logins), signingIn };
  }

  // Only exit codes leave the sandbox. The status output names the account, so it is dropped.
  async function checkLogins() {
    const name = container('status');
    await sb.remove(name);
    await sb.create(name, { home: sb.loginVolume });
    try {
      await sb.start(name);
      const [claude, codex] = await Promise.all([sb.exec(name, STATUS.claude), sb.exec(name, STATUS.codex)]);
      return { claude: claude.code === 0, codex: codex.code === 0 };
    } finally {
      await sb.remove(name);
    }
  }

  return { start, submitCode, cancel, status };
}

export type SignIn = ReturnType<typeof createSignIn>;

const isCli = (value: string): value is Cli => value === 'claude' || value === 'codex';

export function signInRoutes(signIn: SignIn) {
  return new Hono()
    .get('/', async (c) => c.json(await signIn.status()))
    .post('/claude/code', async (c) => {
      const { code } = await c.req.json<{ code?: unknown }>();
      if (typeof code !== 'string' || !code.trim()) return c.json({ error: 'Paste the code first.' }, 400);
      return signIn.submitCode(code)
        ? c.body(null, 204)
        : c.json({ error: 'No Claude sign-in is waiting.' }, 409);
    })
    .post('/:cli', async (c) => {
      const cli = c.req.param('cli');
      if (!isCli(cli)) return c.json({ error: 'not found' }, 404);
      try {
        return c.json(await signIn.start(cli));
      } catch (error) {
        return c.json({ error: (error as Error).message }, 500);
      }
    })
    .delete('/:cli', async (c) => {
      const cli = c.req.param('cli');
      if (!isCli(cli)) return c.json({ error: 'not found' }, 404);
      await signIn.cancel(cli);
      return c.body(null, 204);
    });
}
