import { describe, expect, it } from 'vitest';
import { COOKIE, checkRequest } from '../src/server/auth.ts';
import { createApp } from '../src/server/server.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const app = createApp(TOKEN, null);

function get(path: string, headers: Record<string, string> = {}) {
  return app.request(`http://${HOST}${path}`, { headers: { host: HOST, ...headers } });
}

describe('checkRequest', () => {
  it('accepts a local host, same origin and the right token', () => {
    expect(checkRequest({ host: HOST, origin: `http://${HOST}`, token: TOKEN }, TOKEN)).toBe(200);
    expect(checkRequest({ host: 'localhost:5173', token: TOKEN }, TOKEN)).toBe(200);
  });

  it('rejects other hosts (DNS rebinding) and foreign origins with 403', () => {
    expect(checkRequest({ host: 'evil.example:7420', token: TOKEN }, TOKEN)).toBe(403);
    expect(checkRequest({ host: HOST, origin: 'https://evil.example', token: TOKEN }, TOKEN)).toBe(403);
    expect(checkRequest({ host: undefined, token: TOKEN }, TOKEN)).toBe(403);
  });

  it('rejects a missing or wrong token with 401', () => {
    expect(checkRequest({ host: HOST }, TOKEN)).toBe(401);
    expect(checkRequest({ host: HOST, token: 'b'.repeat(64) }, TOKEN)).toBe(401);
    expect(checkRequest({ host: HOST, token: 'short' }, TOKEN)).toBe(401);
    expect(checkRequest({ host: HOST, token: 'é'.repeat(64) }, TOKEN)).toBe(401);
  });
});

describe('HTTP guard', () => {
  it('returns 401 without the token', async () => {
    expect((await get('/api/health')).status).toBe(401);
  });

  it('returns 403 for a foreign origin, even with the token', async () => {
    const res = await get('/api/health', { cookie: `${COOKIE}=${TOKEN}`, origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('serves the API with the token', async () => {
    const res = await get('/api/health', { cookie: `${COOKIE}=${TOKEN}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('login sets an HttpOnly, SameSite=Strict cookie and redirects home', async () => {
    const res = await get(`/api/login?token=${TOKEN}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${COOKIE}=${TOKEN}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
  });

  it('login refuses a wrong token', async () => {
    expect((await get('/api/login?token=nope')).status).toBe(401);
  });
});
