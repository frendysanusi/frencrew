import { Hono } from 'hono';
import type { GitHubItem, GitHubStatus, GitHubWaiting, SignInStart } from '../shared/types.ts';
import type { Sandboxes } from './sandbox.ts';

const HOST = 'github.com';
const LOGIN = ['gh', 'auth', 'login', '--hostname', HOST, '--git-protocol', 'https', '--web'];
const LINK_TIMEOUT_MS = 30_000;
// How long a token that was read is used before it is read again.
const TOKEN_MS = 10 * 60_000;
const API = 'https://api.github.com/graphql';
// How long GitHub's answer is used before GitHub is asked again.
const WAITING_MS = 2 * 60_000;
const ASK_MS = 15_000;
const MAX_BODY = 4000;
const FIELDS = 'number title url bodyText updatedAt repository { nameWithOwner } author { login }';
const search = (what: string) =>
  `search(query: "is:open ${what} archived:false sort:updated-desc", type: ISSUE, first: 30)`;
const QUERY = `{
  pulls: ${search('is:pr review-requested:@me')} {
    issueCount
    nodes { ... on PullRequest { ${FIELDS} headRefName isDraft isCrossRepository } }
  }
  issues: ${search('is:issue assignee:@me')} { issueCount nodes { ... on Issue { ${FIELDS} } } }
}`;
const NONE: GitHubWaiting = { connected: false, pulls: [], issues: [], totals: { pulls: 0, issues: 0 } };

type Answer = Pick<GitHubWaiting, 'pulls' | 'issues' | 'totals'>;

// GitHub could not be asked. The message is shown to the user.
export class GitHubError extends Error {}

type Node = {
  number: number;
  title: string;
  url: string;
  bodyText: string;
  updatedAt: string;
  repository: { nameWithOwner: string };
  // Nobody, once the account is deleted.
  author: { login: string } | null;
  headRefName?: string;
  isDraft?: boolean;
  isCrossRepository?: boolean;
};

type Found = { issueCount?: number; nodes?: (Partial<Node> | null)[] } | null | undefined;

const toItems = (found: Found): GitHubItem[] =>
  (found?.nodes ?? [])
    .filter((node): node is Node => !!node?.url)
    .map((node) => ({
      repo: node.repository.nameWithOwner,
      number: node.number,
      title: node.title,
      url: node.url,
      body: node.bodyText.slice(0, MAX_BODY),
      author: node.author?.login ?? 'ghost',
      updatedAt: Date.parse(node.updatedAt),
      ...(node.headRefName !== undefined && {
        pull: { branch: node.headRefName, draft: !!node.isDraft, fork: !!node.isCrossRepository },
      }),
    }));

// What `gh auth login` prints once it waits for the browser: a code, and where to type it.
export function parseGitHubLogin(output: string): SignInStart | null {
  const code = output.match(/one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
  const url = output.match(/https:\/\/\S+/)?.[0];
  return code && url ? { url, code } : null;
}

// The GitHub plugin: a sign-in of frencrew's own, for repos that are cloned from GitHub. The
// user signs in through GitHub's own CLI, in a sandbox, and the login is kept in a Docker volume
// that no conversation's sandbox is given. Without it, git's sign-in on this computer is used.
// `repos`: where each repo on GitHub is among the projects, by its `owner/name` in lowercase.
export function createGitHub(
  sb: Pick<Sandboxes, 'create' | 'start' | 'spawn' | 'exec' | 'remove' | 'removeVolume' | 'imageState'>,
  prefix: string,
  {
    fetch = globalThis.fetch,
    repos,
  }: {
    fetch?: typeof globalThis.fetch;
    repos?: () => Promise<Map<string, { projectId: string; dir: string }>>;
  } = {},
) {
  const volume = `${prefix}-github`;
  const signin = `${prefix}-github-signin`;
  const reader = `${prefix}-github-token`;
  let session: { state: 'waiting' | 'done' | 'failed' } | undefined;
  let token: { value: string | null; at: number } | undefined;
  // One container at a time reads the login.
  let reading: Promise<string | null> | undefined;
  // GitHub's last answer, and the token it was given to.
  let asked: ({ token: string; at: number } & Answer) | undefined;
  // One request at a time: whoever asks meanwhile waits for its answer.
  let asking: Promise<Answer | null> | undefined;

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
    asked = undefined;
  }

  const status = async (): Promise<GitHubStatus> => ({
    connected: (await read()) !== null,
    ...(session && { signingIn: session.state }),
  });

  // One request from this computer, with the token. Null when GitHub no longer takes the token.
  // What fetch or GitHub says is not passed on: it is not written for the user.
  async function ask(value: string) {
    const res = await fetch(API, {
      method: 'POST',
      headers: {
        authorization: `bearer ${value}`,
        'user-agent': 'frencrew',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: QUERY }),
      signal: AbortSignal.timeout(ASK_MS),
    }).catch(() => {
      throw new GitHubError('GitHub could not be reached. Check your connection.');
    });
    if (res.status === 401) return null;
    const data = res.ok ? (await res.json().catch(() => null))?.data : null;
    if (!data) throw new GitHubError(`GitHub answered with an error (${res.status}). Try again later.`);
    const [pulls, issues] = [toItems(data.pulls), toItems(data.issues)];
    // How many GitHub has of each, which can be more than it was asked for.
    const totals = {
      pulls: (data.pulls as Found)?.issueCount ?? pulls.length,
      issues: (data.issues as Found)?.issueCount ?? issues.length,
    };
    return { pulls, issues, totals };
  }

  // The open pull requests that ask for the user's review and the open issues assigned to them,
  // each with the project whose repo it is in. None when nobody is signed in.
  async function waiting(): Promise<GitHubWaiting> {
    const value = await read();
    if (!value) return NONE;
    let found = asked?.token === value && Date.now() - asked.at < WAITING_MS ? asked : undefined;
    if (!found) {
      asking ??= ask(value).finally(() => {
        asking = undefined;
      });
      const answer = await asking;
      // Signed out meanwhile: the answer is of a login that is gone.
      if (token?.value !== value) return NONE;
      if (!answer) {
        // Held as signed out until it is read again, so Settings says the same and offers to connect.
        token = { value: null, at: Date.now() };
        return NONE;
      }
      found = asked = { token: value, at: Date.now(), ...answer };
    }
    // Asked every time: a repo may have become a project a moment ago.
    const places = await repos?.();
    if (token?.value !== value) return NONE;
    const placed = (item: GitHubItem) => ({ ...item, ...places?.get(item.repo.toLowerCase()) });
    return {
      connected: true,
      pulls: found.pulls.map(placed),
      issues: found.issues.map(placed),
      totals: found.totals,
    };
  }

  return { start, cancel, signOut, status, waiting, token: read };
}

export type GitHub = ReturnType<typeof createGitHub>;

export function gitHubRoutes(github: GitHub) {
  return new Hono()
    .onError((error, c) => {
      if (error instanceof GitHubError) return c.json({ error: error.message }, 502);
      console.error(`github: ${error.message}`);
      return c.json({ error: 'Something went wrong. Check that Docker is running.' }, 500);
    })
    .get('/', async (c) => c.json(await github.status()))
    .get('/waiting', async (c) => c.json(await github.waiting()))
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
