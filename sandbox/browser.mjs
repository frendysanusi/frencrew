// A conversation's browser, in a container of its own beside the sandbox. Chromium starts when
// something first connects, so a conversation that never uses it pays next to nothing.
// Usage: browser.mjs <port>
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import net from 'node:net';

const port = Number(process.argv[2]);
const inner = port + 1;
// Kept with the conversation, so it stays signed in where the user signed in.
const PROFILE = '/profile';
const START_MS = 20_000;
let chromium;
let ending = false;

function ensure() {
  if (chromium) return;
  // The lock of one that was killed would stop the next from starting.
  rmSync(`${PROFILE}/SingletonLock`, { force: true });
  chromium = spawn(
    'chromium',
    [
      '--headless=new',
      // Its own sandbox needs privileges no sandbox of ours has. This container is the wall instead.
      '--no-sandbox',
      `--remote-debugging-port=${inner}`,
      `--user-data-dir=${PROFILE}`,
      '--window-size=1280,800',
      '--no-first-run',
      // The pages that were open, and sign-ins that last until the browser is closed.
      '--restore-last-session',
      // Without an earlier session it would open its maker's start page, on the internet.
      ...(existsSync('/profile/Default/Sessions') ? [] : ['about:blank']),
      '--disk-cache-size=50000000',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
    ],
    { stdio: 'ignore' },
  );
  const over = () => {
    chromium = undefined;
    if (ending) process.exit();
  };
  chromium.on('exit', over).on('error', over);
}

const server = net.createServer((client) => {
  client.on('error', () => {});
  ensure();
  const until = Date.now() + START_MS;
  const connect = () => {
    if (client.destroyed) return;
    const up = net.connect(inner, '127.0.0.1');
    let open = false;
    up.on('connect', () => {
      open = true;
      client.pipe(up).pipe(client);
    });
    up.on('error', () => {
      if (open || Date.now() > until) return client.destroy();
      setTimeout(connect, 100);
    });
    client.on('close', () => up.destroy());
  };
  connect();
});
server.listen(port, '127.0.0.1');

// Closed this way, Chromium writes down what it has yet to, like a sign-in of a moment ago. Ended by
// a signal it does not.
process.on('SIGTERM', async () => {
  ending = true;
  if (!chromium) process.exit();
  try {
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${inner}/json/version`)).json();
    const ws = new WebSocket(webSocketDebuggerUrl);
    ws.onopen = () => ws.send('{"id":1,"method":"Browser.close"}');
  } catch {
    process.exit();
  }
});
