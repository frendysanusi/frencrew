import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { ServerMessage } from '../shared/types.ts';
import { ensureHome, guard, loadToken, login } from './auth.ts';
import { type Automations, automationRoutes, createAutomations } from './automations.ts';
import type { Config } from './config.ts';
import { openDb } from './db.ts';
import { folderRoutes } from './folders.ts';
import { createGitHub, type GitHub, gitHubRoutes } from './github.ts';
import { createProjects, type Projects, projectRoutes } from './projects.ts';
import { createSandboxes, type Sandboxes, SKILLS_DIR } from './sandbox.ts';
import { createSignIn, type SignIn, signInRoutes } from './signin.ts';
import { createSkills, type Skills, skillRoutes } from './skills.ts';
import { createThreads, type Threads, threadRoutes } from './threads.ts';
import { createToolUsage, type ToolUsage } from './tools.ts';
import { updateRoutes } from './updates.ts';
import { attachWebSocket } from './ws.ts';

const WEB_DIR = fileURLToPath(new URL('../../dist/web', import.meta.url));

export function createApp(
  token: string,
  webDir: string | null,
  signIn?: SignIn,
  threads?: Threads,
  projects?: Projects,
  skills?: Skills,
  automations?: Automations,
  sandboxes?: Sandboxes,
  github?: GitHub,
  usage?: ToolUsage,
) {
  const app = new Hono();
  app.get('/api/login', login(token));
  app.use('*', guard(token));
  app.get('/api/health', (c) => c.json({ ok: true }));
  if (signIn) app.route('/api/signin', signInRoutes(signIn));
  if (threads) app.route('/api/threads', threadRoutes(threads));
  if (projects) app.route('/api/projects', projectRoutes(projects));
  app.route('/api/folders', folderRoutes());
  if (skills) app.route('/api/skills', skillRoutes(skills));
  if (automations) app.route('/api/automations', automationRoutes(automations));
  // Another image may offer other models, like another login does.
  if (sandboxes)
    app.route(
      '/api/sandbox',
      updateRoutes(sandboxes, () => threads?.loginChanged(), usage),
    );
  if (github) app.route('/api/plugins/github', gitHubRoutes(github));
  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));
  if (webDir) {
    app.use('/*', serveStatic({ root: webDir }));
    app.get('*', serveStatic({ root: webDir, path: 'index.html' }));
  }
  return app;
}

export async function startServer(config: Config, given?: Sandboxes) {
  const home = ensureHome(config.home);
  const sandboxes = given ?? createSandboxes(config.prefix, undefined, join(home, 'versions.json'));
  const token = loadToken(home);
  const { db, sqlite } = openDb(home);
  const signIn = createSignIn(sandboxes, config.prefix, () => threads.loginChanged());
  // The WebSocket server exists only once the HTTP server listens.
  let broadcast: (message: ServerMessage) => void = () => {};
  const github = createGitHub(sandboxes, config.prefix, { repos: () => projects.onGitHub() });
  const projects = createProjects(db, { clones: join(home, 'repos'), token: github.token });
  const skills = createSkills(db, SKILLS_DIR, join(home, 'skills'));
  const usage = createToolUsage(db, sandboxes.tools);
  const threads = createThreads({
    db,
    ran: usage.record,
    projects,
    skills: skills.mounts,
    uploads: join(home, 'uploads'),
    // Mounted into sandboxes, and Docker takes no relative path.
    shared: resolve(home, 'shared'),
    sb: sandboxes,
    prefix: config.prefix,
    broadcast: (message) => broadcast(message),
    // Until the image is ready, the status reports every CLI as signed out.
    claudeSignedIn: async () => {
      await sandboxes.ensureImage();
      return (await signIn.status()).claude;
    },
    codexSignedIn: async () => {
      await sandboxes.ensureImage();
      return (await signIn.status()).codex;
    },
  });
  threads.start();
  const automations = createAutomations({ db, threads });
  automations.start();
  const web = existsSync(WEB_DIR) ? WEB_DIR : null;
  const app = createApp(token, web, signIn, threads, projects, skills, automations, sandboxes, github, usage);

  const server = await new Promise<Server>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port }, () =>
      resolve(s as Server),
    );
  });
  const { wss, broadcast: send } = attachWebSocket(server, token, threads);
  broadcast = send;
  const { address, port } = server.address() as AddressInfo;

  return {
    address,
    port,
    token,
    loginUrl: `http://127.0.0.1:${config.webPort ?? port}/api/login?token=${token}`,
    async close() {
      await automations.close();
      await threads.close();
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => server.close(resolve));
      sqlite.close();
    },
  };
}
