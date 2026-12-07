import { type Server, STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';
import { parse } from 'hono/utils/cookie';
import { WebSocketServer } from 'ws';
import type { ServerMessage } from '../shared/types.ts';
import { COOKIE, checkRequest } from './auth.ts';

function reject(socket: Duplex, status: number) {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
}

export function attachWebSocket(server: Server, token: string) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://local').pathname !== '/ws') return reject(socket, 404);
    const status = checkRequest(
      {
        host: req.headers.host,
        origin: req.headers.origin,
        token: parse(req.headers.cookie ?? '', COOKIE)[COOKIE],
      },
      token,
    );
    if (status !== 200) return reject(socket, status);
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
