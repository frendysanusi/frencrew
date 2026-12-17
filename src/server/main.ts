import { spawn } from 'node:child_process';
import { loadConfig } from './config.ts';
import { startServer } from './server.ts';

const config = loadConfig();
const running = await startServer(config);
console.log(`frencrew is running. Log in with this link:\n  ${running.loginUrl}`);
// Opens the app, logged in. Not in development, where every restart would open another tab.
if (!config.webPort) {
  spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [running.loginUrl], {
    stdio: 'ignore',
    detached: true,
  })
    .on('error', () => {})
    .unref();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await running.close();
    process.exit(0);
  });
}
