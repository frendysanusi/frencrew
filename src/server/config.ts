import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export type Config = {
  home: string;
  // Names this instance's Docker containers, volumes and networks, so dev and tests never touch real data.
  prefix: string;
  port: number;
  // Port the browser uses, when it differs from `port` (the Vite dev server).
  webPort: number | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const home = env.FRENCREW_HOME ?? join(homedir(), '.frencrew');
  return {
    home,
    prefix: basename(home).replace(/^\./, ''),
    port: Number(env.FRENCREW_PORT ?? 7420),
    webPort: env.FRENCREW_WEB_PORT ? Number(env.FRENCREW_WEB_PORT) : null,
  };
}
