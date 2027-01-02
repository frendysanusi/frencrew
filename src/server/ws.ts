import { type Server, STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';
import { parse } from 'hono/utils/cookie';
import { type WebSocket, WebSocketServer } from 'ws';
import type { ServerMessage } from '../shared/types.ts';
import { COOKIE, checkRequest } from './auth.ts';
import { ThreadError, type Threads, terminalSize } from './threads.ts';

// The largest picture of a page that is passed on, and the largest action.
const MAX_PICTURE = 16 * 2 ** 20;
const MAX_ACTION = 100_000;

function reject(socket: Duplex, status: number) {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
}

async function showBrowser(ws: WebSocket, threads: Pick<Threads, 'attachBrowser'>, id: string) {
  ws.on('error', () => {});
  const left = () => ws.readyState !== ws.OPEN;
  const leaving = new AbortController();
  ws.on('close', () => leaving.abort());
  const view = await threads.attachBrowser(id, leaving.signal).catch((error) => {
    // Whoever asked has left, which is why it stopped starting.
    if (left()) return null;
    const code = error instanceof ThreadError ? 4000 + error.status : 4500;
    if (code === 4500) console.error(`thread ${id}: the browser did not open: ${error.message}`);
    ws.close(code);
    return null;
  });
  if (!view) return;
  view.stdin.on('error', () => {});
  const leave = () => view.stdin.end();
  if (left()) return leave();
  ws.on('close', leave);
  ws.on('message', (data) => {
    const action = String(data);
    // One action is one line. Every picture is answered with `drawn`, which is not the user's doing.
    if (action.includes('\n')) return;
    view.stdin.write(`${action}\n`);
    if (action !== '{"do":"drawn"}') view.used();
  });
  // Each message: its length, its type, its body. It comes from the sandbox, so it may be anything.
  let rest: Buffer = Buffer.alloc(0);
  view.output.on('data', (chunk: Buffer) => {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    while (rest.length >= 5) {
      const end = 5 + rest.readUInt32BE(0);
      if (end > MAX_PICTURE) return ws.close();
      if (rest.length < end) return;
      const body = rest.subarray(5, end);
      if (!left()) ws.send(rest[4] === 1 ? body : body.toString());
      rest = rest.subarray(end);
    }
  });
  void view.exited.then(() => ws.close());
}

// `/ws` carries the app's updates. `/ws/terminal/<thread id>` is one thread's terminal:
// binary frames are keystrokes and output, and a text frame is a new size as JSON.
// `/ws/browser/<thread id>` is its browser: pictures come as binary frames and the page's state as
// JSON, and what the user does there goes the other way as JSON.
export function attachWebSocket(
  server: Server,
  token: string,
  threads?: Pick<Threads, 'attachTerminal' | 'attachBrowser'>,
) {
  const wss = new WebSocketServer({ noServer: true });
  const terminals = new WebSocketServer({ noServer: true });
  const browsers = new WebSocketServer({ noServer: true, maxPayload: MAX_ACTION });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const [, what, threadId] = url.pathname.match(/^\/ws\/(terminal|browser)\/([^/]+)$/) ?? [];
    if (url.pathname !== '/ws' && !(threads && threadId)) return reject(socket, 404);
    const status = checkRequest(
      {
        host: req.headers.host,
        origin: req.headers.origin,
        token: parse(req.headers.cookie ?? '', COOKIE)[COOKIE],
      },
      token,
    );
    if (status !== 200) return reject(socket, status);
    if (threads && threadId && what === 'browser') {
      return browsers.handleUpgrade(req, socket, head, (ws) => void showBrowser(ws, threads, threadId));
    }
    if (threads && threadId) {
      const size = terminalSize(Object.fromEntries(url.searchParams));
      return terminals.handleUpgrade(req, socket, head, async (ws) => {
        // What arrives while the terminal is being attached is kept: keystrokes in order, and the last size.
        const early: Buffer[] = [];
        let resized: string | undefined;
        ws.on('message', (data, binary) => {
          if (binary) early.push(data as Buffer);
          else resized = String(data);
        });
        const view = await threads.attachTerminal(threadId, size).catch(() => null);
        if (!view) return ws.close(4404, 'The terminal is not open.');
        ws.removeAllListeners('message');
        for (const data of early) view.stream.write(data);
        view.stream.on('data', (chunk: Buffer) => ws.send(chunk));
        view.stream.on('close', () => ws.close());
        ws.on('message', (data, binary) => {
          if (binary) return void view.stream.write(data as Buffer);
          try {
            const { cols, rows } = terminalSize(JSON.parse(String(data)));
            void view.resize(cols, rows);
          } catch {}
        });
        if (resized) ws.emit('message', Buffer.from(resized), false);
        ws.on('close', () => void view.detach());
        if (ws.readyState !== ws.OPEN) void view.detach();
      });
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const hello: ServerMessage = { type: 'hello' };
      ws.send(JSON.stringify(hello));
    });
  });
  const broadcast = (message: ServerMessage) => {
    const data = JSON.stringify(message);
    for (const client of wss.clients) if (client.readyState === client.OPEN) client.send(data);
  };
  return { wss, broadcast };
}
