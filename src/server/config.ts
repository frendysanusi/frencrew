import { homedir } from 'node:os';
import { join } from 'node:path';

export type Config = {
  home: string;
  port: number;
  // Port the browser uses, when it differs from `port` (the Vite dev server).
  webPort: number | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    home: env.FRENCREW_HOME ?? join(homedir(), '.frencrew'),
    port: Number(env.FRENCREW_PORT ?? 7420),
    webPort: env.FRENCREW_WEB_PORT ? Number(env.FRENCREW_WEB_PORT) : null,
  };
}
