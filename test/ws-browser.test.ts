import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { COOKIE } from '../src/server/auth.ts';
import { ThreadError } from '../src/server/threads.ts';
import { attachWebSocket } from '../src/server/ws.ts';

const TOKEN = 'a'.repeat(64);
const framed = (type: number, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length);
  head[4] = type;
  return Buffer.concat([head, body]);
};

const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(what()).toBe(true);
};

// A server whose only conversation is `one`. `two` is still starting, and `three` is broken.
async function serve() {
  const stdin = new PassThrough();
  const output = new PassThrough();
  let used = 0;
  const attachBrowser = async (id: string) => {
    if (id === 'two') throw new ThreadError(409, 'starting');
    if (id === 'three') throw new Error('docker said no');
    return { stdin, output, exited: new Promise<number>(() => {}), used: () => void used++ };
  };
  const server = createServer();
  attachWebSocket(server, TOKEN, { attachBrowser } as never);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const connect = (id: string, token = TOKEN) =>
    new WebSocket(`ws://127.0.0.1:${port}/ws/browser/${id}`, { headers: { cookie: `${COOKIE}=${token}` } });
  return { stdin, output, connect, used: () => used, close: () => server.close() };
}

describe('the browser over the WebSocket', () => {
  it('passes on pictures and the page however they are cut, and what the user does', async () => {
    const s = await serve();
    const ws = s.connect('one');
    const got: (string | Buffer)[] = [];
    ws.on('message', (data, binary) => got.push(binary ? (data as Buffer) : String(data)));
    await once(ws, 'open');
    const sent = Buffer.concat([framed(0, Buffer.from('{"url":"x"}')), framed(1, Buffer.from([1, 2, 3]))]);
    for (const byte of sent) s.output.write(Buffer.from([byte]));
    s.output.write(sent);
    await until(() => got.length === 4);
    expect(got).toEqual(['{"url":"x"}', Buffer.from([1, 2, 3]), '{"url":"x"}', Buffer.from([1, 2, 3])]);

    ws.send('{"do":"drawn"}');
    ws.send('{"do":"back"}\n{"do":"reload"}');
    ws.send('{"do":"back"}');
    let typed = '';
    s.stdin.on('data', (chunk) => (typed += chunk));
    await until(() => typed.includes('back'));
    expect(typed).toBe('{"do":"drawn"}\n{"do":"back"}\n');
    expect(s.used()).toBe(1);

    ws.close();
    await until(() => s.stdin.writableEnded);
    s.close();
  });

  it('tells starting from broken, needs the login, and drops a view that sends nonsense', async () => {
    const s = await serve();
    expect((await once(s.connect('two'), 'close'))[0]).toBe(4409);
    expect((await once(s.connect('three'), 'close'))[0]).toBe(4500);
    const stranger = s.connect('one', 'wrong');
    expect(((await once(stranger, 'unexpected-response'))[1] as { statusCode: number }).statusCode).toBe(401);
    const ws = s.connect('one');
    await once(ws, 'open');
    s.output.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 1]));
    await once(ws, 'close');
    s.close();
  });
});
