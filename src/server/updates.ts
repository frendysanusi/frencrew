import { type Context, Hono } from 'hono';
import type { ImageSize, SandboxVersions, Versions } from '../shared/types.ts';
import { readVersions, type Sandboxes } from './sandbox.ts';
import { breakdown, PRESETS, type ToolUsage, withoutTool, withTool } from './tools.ts';

const REGISTRY = 'https://registry.npmjs.org';
const CLAUDE_CODE = '@anthropic-ai/claude-code';
const CODEX = '@openai/codex';
const CLAUDE_ACP = '@agentclientprotocol/claude-agent-acp';
const CODEX_ACP = '@agentclientprotocol/codex-acp';

type Release = { version?: string; dependencies?: Record<string, string> };

// The newest versions that go together, from the npm registry: each CLI's adapter, the newest
// Claude Code, and the Codex that its adapter is built for. Only package names leave this computer.
export async function latestVersions(get: typeof fetch = fetch): Promise<Versions> {
  const release = async (name: string) => {
    const res = await get(`${REGISTRY}/${name}/latest`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`npm answered ${res.status} for ${name}`);
    return (await res.json()) as Release;
  };
  const [claude, claudeAcp, codexAcp] = await Promise.all([CLAUDE_CODE, CLAUDE_ACP, CODEX_ACP].map(release));
  const found = readVersions({
    CLAUDE_CODE: claude?.version,
    CLAUDE_ACP: claudeAcp?.version,
    CODEX: codexAcp?.dependencies?.[CODEX]?.replace(/^[\^~]/, ''),
    CODEX_ACP: codexAcp?.version,
  });
  if (!found) throw new Error('npm did not name a version for every part');
  return found;
}

// `changed`: called once another image is in use, as it may offer other models.
export function updateRoutes(
  sb: Pick<
    Sandboxes,
    'versions' | 'update' | 'rollback' | 'imageState' | 'tools' | 'hasBrowser' | 'setTools' | 'weigh'
  >,
  changed: () => void,
  usage?: ToolUsage,
) {
  const now = (): SandboxVersions => ({
    ...sb.versions(),
    image: sb.imageState(),
    browser: sb.hasBrowser(),
  });
  let building: Promise<void> | undefined;
  // One build at a time. The answer does not wait for it: the page watches the image's state.
  const build = (work: () => Promise<void>) => {
    if (building) return false;
    building = work()
      .then(changed, (error) => console.error(`sandbox: the update did not build: ${error.message}`))
      .finally(() => {
        building = undefined;
      });
    return true;
  };
  const answer = (started: boolean) =>
    started ? { ...now(), image: 'building' as const } : { error: 'An update is already running.' };
  // Rebuilds with another list of tools, or says what is wrong with the change that was asked for.
  const change = (c: Context, list: () => string[]) => {
    let tools: string[];
    try {
      tools = list();
    } catch (error) {
      return c.json({ error: (error as Error).message }, 400);
    }
    const started = build(() => sb.setTools(tools));
    return c.json(answer(started), started ? 200 : 409);
  };
  return (
    new Hono()
      .get('/', (c) => c.json(now()))
      .get('/latest', async (c) => {
        try {
          return c.json(await latestVersions());
        } catch (error) {
          console.error(`sandbox: ${(error as Error).message}`);
          return c.json({ error: "Couldn't check for updates. Check your connection." }, 502);
        }
      })
      // What is installed is what npm names now, never what a request says.
      .post('/update', async (c) => {
        let newest: Versions;
        try {
          newest = await latestVersions();
        } catch {
          return c.json({ error: "Couldn't check for updates. Check your connection." }, 502);
        }
        const started = build(() => sb.update(newest));
        return c.json(answer(started), started ? 200 : 409);
      })
      // What the image weighs and what of, with how often each tool was run.
      .get('/tools', async (c) => {
        const weighed = await sb.weigh();
        const counted = usage?.read();
        const added = sb.tools();
        const parts = breakdown(weighed?.layers ?? [], added).map((part) => ({
          ...part,
          ...(part.tool && (counted?.of(part.id) ?? { uses: 0, lastUsed: null })),
        }));
        const size: ImageSize = {
          image: sb.imageState(),
          size: weighed?.size ?? null,
          disk: weighed?.disk ?? null,
          parts,
          available: PRESETS.filter((tool) => !parts.some((part) => part.id === tool.id)).map(
            ({ id, name, about }) => ({ id, name, about }),
          ),
          since: counted?.since ?? null,
        };
        return c.json(size);
      })
      // Adds a tool to the image: one frencrew knows by name, or anything mise installs.
      .post('/tools', async (c) => {
        const { tool } = await c.req.json().catch(() => ({}));
        return change(c, () => withTool(sb.tools(), tool));
      })
      // Takes a tool out of the image. Either way the image is built again.
      .delete('/tools/:id', (c) => change(c, () => withoutTool(sb.tools(), c.req.param('id'))))
      // Undoes the last update. Again undoes the one before it.
      .post('/rollback', (c) => {
        if (!sb.versions().previous) return c.json({ error: 'There is no earlier version.' }, 409);
        const started = build(sb.rollback);
        return c.json(answer(started), started ? 200 : 409);
      })
  );
}
