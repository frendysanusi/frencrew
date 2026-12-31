import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { COOKIE } from '../src/server/auth.ts';
import { startServer } from '../src/server/server.ts';

let home: string;
let running: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  home = join(mkdtempSync(join(tmpdir(), 'frencrew-test-')), 'home');
  running = await startServer({ home, prefix: 'frencrew-test-server', port: 0, webPort: null });
});

afterAll(async () => {
  await running.close();
  rmSync(join(home, '..'), { recursive: true, force: true });
});

function connect(headers: Record<string, string>) {
  const url = `ws://127.0.0.1:${running.port}/ws`;
  return new Promise<{ status: number; message?: unknown }>((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode ?? 0 }));
    ws.on('message', (data) => {
      resolve({ status: 101, message: JSON.parse(String(data)) });
      ws.close();
    });
    ws.on('error', () => {});
  });
}

describe('first start', () => {
  it('creates the home folder, token and database with owner-only permissions', () => {
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, 'token')).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, 'frencrew.db')).mode & 0o777).toBe(0o600);
  });

  it('applies migrations', () => {
    const db = new Database(join(home, 'frencrew.db'), { readonly: true });
    const tables = db
      .prepare("select name from sqlite_master where type = 'table' and name not like '\\_\\_%' escape '\\'")
      .all()
      .map((row) => (row as { name: string }).name)
      .sort();
    db.close();
    expect(tables).toEqual([
      'automation_runs',
      'automations',
      'events',
      'projects',
      'skill_folders',
      'skill_projects',
      'skills',
      'thread_repos',
      'threads',
      'tool_uses',
    ]);
  });

  it('listens on 127.0.0.1 only and prints a local login link', () => {
    expect(running.address).toBe('127.0.0.1');
    expect(running.loginUrl).toBe(`http://127.0.0.1:${running.port}/api/login?token=${running.token}`);
  });
});

describe('WebSocket guard', () => {
  it('rejects a connection without the token with 401', async () => {
    expect((await connect({})).status).toBe(401);
  });

  it('rejects a foreign origin with 403', async () => {
    const result = await connect({ cookie: `${COOKIE}=${running.token}`, origin: 'https://evil.example' });
    expect(result.status).toBe(403);
  });

  it('accepts the token and says hello', async () => {
    const result = await connect({ cookie: `${COOKIE}=${running.token}` });
    expect(result).toEqual({ status: 101, message: { type: 'hello' } });
  });
});
