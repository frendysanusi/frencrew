import { type Server, STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';
import { parse } from 'hono/utils/cookie';
import { WebSocketServer } from 'ws';
import type { ServerMessage } from '../shared/types.ts';
import { COOKIE, checkRequest } from './auth.ts';
import { type Threads, terminalSize } from './threads.ts';

function reject(socket: Duplex, status: number) {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
}

// `/ws` carries the app's updates. `/ws/terminal/<thread id>` is one thread's terminal:
// binary frames are keystrokes and output, and a text frame is a new size as JSON.
export function attachWebSocket(server: Server, token: string, threads?: Pick<Threads, 'attachTerminal'>) {
  const wss = new WebSocketServer({ noServer: true });
  const terminals = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const threadId = url.pathname.match(/^\/ws\/terminal\/([^/]+)$/)?.[1];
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
