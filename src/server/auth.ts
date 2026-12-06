import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, Handler, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

export const COOKIE = 'frencrew_token';
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);
const MESSAGES = { 401: 'Open the login link printed in the terminal.', 403: 'Forbidden.' } as const;

export function ensureHome(home: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  return home;
}

export function loadToken(home: string): string {
  const file = join(home, 'token');
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  chmodSync(file, 0o600);
  return readFileSync(file, 'utf8').trim();
}

function sameToken(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  try {
    return LOCAL_HOSTNAMES.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

// Host blocks DNS rebinding, Origin blocks other sites, the token proves it is our browser.
export function checkRequest(
  req: { host?: string; origin?: string; token?: string },
  expected: string,
): 200 | 401 | 403 {
  if (!isLocalHost(req.host)) return 403;
  if (req.origin && req.origin !== `http://${req.host}`) return 403;
  if (!sameToken(req.token, expected)) return 401;
  return 200;
}

function check(c: Context, given: string | undefined, expected: string) {
  return checkRequest({ host: c.req.header('host'), origin: c.req.header('origin'), token: given }, expected);
}

export function login(token: string): Handler {
  return (c) => {
    const status = check(c, c.req.query('token'), token);
    if (status !== 200) return c.text(MESSAGES[status], status);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', path: '/' });
    return c.redirect('/');
  };
}

export function guard(token: string): MiddlewareHandler {
  return async (c, next) => {
    const status = check(c, getCookie(c, COOKIE), token);
    if (status !== 200) return c.text(MESSAGES[status], status);
    await next();
  };
}
