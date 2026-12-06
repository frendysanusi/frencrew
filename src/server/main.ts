import { loadConfig } from './config.ts';
import { startServer } from './server.ts';

const running = await startServer(loadConfig());
console.log(`frencrew is running. Open:\n  ${running.loginUrl}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await running.close();
    process.exit(0);
  });
}
