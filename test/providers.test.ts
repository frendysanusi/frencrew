import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../src/server/auth.ts';
import { createProviders } from '../src/server/providers.ts';
import { createApp } from '../src/server/server.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '127.0.0.1:7420';
const KEY = 'sk-or-v1-0123456789abcdef';
const OPENROUTER = {
  name: 'OpenRouter',
  baseURL: 'https://openrouter.ai/api/v1/',
  key: KEY,
  models: ['meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen3-coder:free'],
};

function setup(home = mkdtempSync(join(tmpdir(), 'frencrew-providers-'))) {
  const providers = createProviders(home);
  const app = createApp(TOKEN, null, undefined, undefined, undefined, undefined, undefined, providers);
  const call = async (method: string, path = '', body?: unknown) => {
    const res = await app.request(`http://${HOST}/api/providers${path}`, {
      method,
      headers: { host: HOST, cookie: `${COOKIE}=${TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  const file = (name: string) => readFileSync(join(home, name), 'utf8');
  return { home, providers, call, file };
}

describe('providers', () => {
  it('keeps a provider in OpenCode’s shape, and its key in a file of its own that nothing shows', async () => {
    const t = setup();
    const added = await t.call('POST', '', OPENROUTER);
    expect(added.status).toBe(201);
    expect(added.body).toEqual({
      id: 'openrouter',
      name: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      models: [
        { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'meta-llama/llama-3.3-70b-instruct:free' },
        { id: 'qwen/qwen3-coder:free', name: 'qwen/qwen3-coder:free' },
      ],
      hasKey: true,
    });
    const listed = await t.call('GET');
    expect(listed.body).toEqual([added.body]);
    expect(added.text + listed.text).not.toContain(KEY);

    expect(JSON.parse(t.file('providers.json'))).toEqual({
      provider: {
        openrouter: {
          name: 'OpenRouter',
          options: { baseURL: 'https://openrouter.ai/api/v1' },
          models: { 'meta-llama/llama-3.3-70b-instruct:free': {}, 'qwen/qwen3-coder:free': {} },
        },
      },
    });
    expect(JSON.parse(t.file('secrets'))).toEqual({ openrouter: KEY });
    expect(statSync(join(t.home, 'secrets')).mode & 0o777).toBe(0o600);

    // What frennn is started with, and what the picker and the offline proxy are told.
    expect(t.providers.forAgent().openrouter?.options).toEqual({
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: KEY,
    });
    expect(t.providers.models()[0]).toEqual({
      value: 'openrouter/meta-llama/llama-3.3-70b-instruct:free',
      name: 'meta-llama/llama-3.3-70b-instruct:free',
      description: 'OpenRouter',
    });
    expect(t.providers.hosts()).toEqual(['openrouter.ai']);
  });

  it('changes a provider and keeps its key unless a new one is given, and removes both', async () => {
    const t = setup();
    await t.call('POST', '', OPENROUTER);
    const before = t.providers.version();
    const edited = await t.call('PUT', '/openrouter', {
      name: 'OR',
      baseURL: 'https://openrouter.ai/api/v1',
      models: ['qwen/qwen3-coder:free'],
    });
    expect([edited.status, edited.body.name, edited.body.models.length]).toEqual([200, 'OR', 1]);
    expect(t.providers.version()).toBeGreaterThan(before);
    expect(t.providers.forAgent().openrouter?.options.apiKey).toBe(KEY);

    await t.call('PUT', '/openrouter', { ...OPENROUTER, key: 'sk-new' });
    expect(JSON.parse(t.file('secrets'))).toEqual({ openrouter: 'sk-new' });

    // A second start reads what the first one saved.
    expect(setup(t.home).providers.forAgent().openrouter?.options.apiKey).toBe('sk-new');

    expect((await t.call('DELETE', '/openrouter')).status).toBe(204);
    expect((await t.call('GET')).body).toEqual([]);
    expect(t.file('secrets')).not.toContain('sk-new');
    expect((await t.call('DELETE', '/openrouter')).status).toBe(404);
    expect((await t.call('PUT', '/openrouter', OPENROUTER)).status).toBe(404);
  });

  it('refuses what would not work or could not be kept safely', async () => {
    const t = setup();
    const refused = async (change: object) => (await t.call('POST', '', { ...OPENROUTER, ...change })).status;
    expect(await refused({ name: ' ' })).toBe(400);
    expect(await refused({ name: '!!!' })).toBe(400);
    expect(await refused({ baseURL: 'http://openrouter.ai/api/v1' })).toBe(400);
    expect(await refused({ baseURL: 'https://openrouter.ai:8443/v1' })).toBe(400);
    expect(await refused({ baseURL: 'not a url' })).toBe(400);
    expect(await refused({ key: '' })).toBe(400);
    expect(await refused({ key: 'sk-1\r\nx-other: 1' })).toBe(400);
    expect(await refused({ models: [] })).toBe(400);
    expect(await refused({ models: ['a model'] })).toBe(400);
    expect((await t.call('GET')).body).toEqual([]);

    expect(await refused({})).toBe(201);
    const twice = await t.call('POST', '', OPENROUTER);
    expect([twice.status, twice.body.error]).toEqual([409, 'There is already a provider named openrouter.']);
  });

  it('starts with what can be used of files written by hand, and does not offer a provider without a key', async () => {
    const t = setup();
    writeFileSync(
      join(t.home, 'providers.json'),
      JSON.stringify({
        provider: {
          groq: {
            name: 'Groq',
            options: { baseURL: 'https://api.groq.com/openai/v1' },
            models: { 'llama-3.3-70b-versatile': { name: 'Llama 3.3' } },
          },
          local: { name: 'Local', options: { baseURL: 'http://localhost:11434/v1' }, models: { x: {} } },
          'Bad Id': { name: 'x', options: { baseURL: 'https://x.test' }, models: { x: {} } },
        },
      }),
    );
    const again = setup(t.home);
    expect((await again.call('GET')).body).toEqual([
      {
        id: 'groq',
        name: 'Groq',
        baseURL: 'https://api.groq.com/openai/v1',
        models: [{ id: 'llama-3.3-70b-versatile', name: 'Llama 3.3' }],
        hasKey: false,
      },
    ]);
    expect([again.providers.models(), again.providers.hosts(), again.providers.forAgent()]).toEqual([
      [],
      [],
      {},
    ]);

    // The name given to a model by hand outlives an edit.
    const keyed = await again.call('PUT', '/groq', {
      name: 'Groq',
      baseURL: 'https://api.groq.com/openai/v1',
      key: KEY,
      models: ['llama-3.3-70b-versatile'],
    });
    expect(keyed.body.models).toEqual([{ id: 'llama-3.3-70b-versatile', name: 'Llama 3.3' }]);
    expect(again.providers.models()).toHaveLength(1);
  });

  it('asks for the key again when a provider moves to another host, and never lends a key left in the file', async () => {
    const t = setup();
    await t.call('POST', '', OPENROUTER);
    const { key: _key, ...noKey } = OPENROUTER;
    const moved = await t.call('PUT', '/openrouter', { ...noKey, baseURL: 'https://elsewhere.test/v1' });
    expect([moved.status, moved.body.error]).toEqual([400, 'Paste the API key for the new address.']);
    expect(t.providers.forAgent().openrouter?.options.baseURL).toBe('https://openrouter.ai/api/v1');
    // Another path on the same host is the same provider.
    expect(
      (await t.call('PUT', '/openrouter', { ...noKey, baseURL: 'https://openrouter.ai/v2' })).status,
    ).toBe(200);

    writeFileSync(join(t.home, 'secrets'), JSON.stringify({ openrouter: KEY, groq: 'sk-left-behind' }));
    const again = setup(t.home);
    const lent = await again.call('POST', '', {
      name: 'Groq',
      baseURL: 'https://groq.test/v1',
      models: ['x'],
    });
    expect(lent.status).toBe(400);
  });

  it('changes nothing when a change cannot be written', async () => {
    const t = setup();
    await t.call('POST', '', OPENROUTER);
    // Stands in for a full disk: the file a change is first written to cannot be made.
    mkdirSync(join(t.home, 'providers.json.new'));
    const failed = await t.call('PUT', '/openrouter', {
      ...OPENROUTER,
      baseURL: 'https://elsewhere.test/v1',
      key: 'sk-new',
    });
    expect(failed.status).toBe(500);
    expect((await t.call('DELETE', '/openrouter')).status).toBe(500);
    const kept = { baseURL: 'https://openrouter.ai/api/v1', apiKey: KEY };
    expect(t.providers.forAgent().openrouter?.options).toEqual(kept);
    rmSync(join(t.home, 'providers.json.new'), { recursive: true });
    expect(setup(t.home).providers.forAgent().openrouter?.options).toEqual(kept);
  });

  it('does not write over a file it could not read', async () => {
    for (const spoil of [
      (home: string) => writeFileSync(join(home, 'secrets'), 'not json'),
      (home: string) => chmodSync(join(home, 'secrets'), 0o000),
      (home: string) => writeFileSync(join(home, 'providers.json'), '[]'),
    ]) {
      const t = setup();
      await t.call('POST', '', OPENROUTER);
      const both = () => {
        chmodSync(join(t.home, 'secrets'), 0o600);
        return [t.file('secrets'), t.file('providers.json')];
      };
      spoil(t.home);
      const spoiled = both();
      spoil(t.home);
      const again = setup(t.home);
      expect((await again.call('GET')).body).toEqual([]);
      expect(again.providers.models()).toEqual([]);
      const added = await again.call('POST', '', { ...OPENROUTER, name: 'Other' });
      expect(added.status).toBe(409);
      expect(added.body.error).toMatch(/cannot be read\. Fix or remove it, then restart frencrew\.$/);
      expect(both()).toEqual(spoiled);
    }
  });

  it('refuses a URL that would not be read back, and models that are not names', async () => {
    const t = setup();
    const long = await t.call('POST', '', {
      ...OPENROUTER,
      baseURL: `https://api.example/${'é'.repeat(50)}`,
    });
    expect(long.status).toBe(400);
    expect((await t.call('POST', '', { ...OPENROUTER, models: [null, false] })).status).toBe(400);
    expect((await t.call('POST', '', { ...OPENROUTER, models: 'x' })).status).toBe(400);
    writeFileSync(
      join(t.home, 'providers.json'),
      JSON.stringify({
        provider: { a: { name: 'A', options: { baseURL: 'https://a.test/v1' }, models: ['llama'] } },
      }),
    );
    expect((await setup(t.home).call('GET')).body).toEqual([]);
  });
});
