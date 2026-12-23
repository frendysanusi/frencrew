import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import type { Provider } from '../shared/types.ts';

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
// A model's id as its provider writes it, such as `meta-llama/llama-3.3-70b-instruct:free`.
const MODEL = /^[\w.:@/-]{1,100}$/;
// A model as it is picked and kept by a conversation: `provider/model`.
export const PICKED = /^[a-z0-9][a-z0-9-]{0,31}\/[\w.:@/-]{1,100}$/;
// One line of printable characters: it is sent as a header.
const KEY = /^[\x21-\x7e]{1,500}$/;
const MAX_PROVIDERS = 20;
const MAX_MODELS = 100;

export class ProviderError extends Error {
  status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// One entry of `provider` in `providers.json`, which has the shape of OpenCode's config.
type Entry = { name: string; options: { baseURL: string }; models: Record<string, { name?: string }> };

// The entry as it may be kept, from what was sent or found in the file.
function check(given: unknown): Entry {
  const { name, options, models } = (given ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) {
    throw new ProviderError(400, 'Give it a name of up to 40 characters.');
  }
  const baseURL = (options as { baseURL?: unknown } | undefined)?.baseURL;
  const url = typeof baseURL === 'string' ? URL.parse(baseURL.trim()) : null;
  const address = url && `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  // The key goes there in a header, and the offline proxy carries HTTPS on its usual port only.
  if (url?.protocol !== 'https:' || url.port || !address || address.length > 300) {
    throw new ProviderError(400, 'The base URL must start with https:// and name no port.');
  }
  const listed = Object.entries(models && typeof models === 'object' && !Array.isArray(models) ? models : {});
  if (!listed.length || listed.length > MAX_MODELS || !listed.every(([id]) => MODEL.test(id))) {
    throw new ProviderError(400, `List 1 to ${MAX_MODELS} model ids, one on each line, without spaces.`);
  }
  return {
    name: name.trim(),
    options: { baseURL: address },
    models: Object.fromEntries(
      listed.map(([id, about]) => {
        const called = (about as { name?: unknown } | null)?.name;
        return [id, typeof called === 'string' && called.trim() ? { name: called.trim().slice(0, 100) } : {}];
      }),
    ),
  };
}

// The providers frennn can call, kept in two files in frencrew's folder: `providers.json` says
// where each is and which models it has, and `secrets` holds their keys.
export function createProviders(home: string) {
  const files = { providers: join(home, 'providers.json'), secrets: join(home, 'secrets') };
  // A file that is there and cannot be used: nothing is written while that lasts, or the next
  // change would replace what it holds.
  let unread: string | undefined;
  const read = (file: string): Record<string, unknown> => {
    try {
      const found: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (found && typeof found === 'object' && !Array.isArray(found))
        return found as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    }
    unread = file;
    return {};
  };
  // What a hand-edited file holds is checked like what is sent.
  let providers = new Map<string, Entry>();
  for (const [id, given] of Object.entries(read(files.providers).provider ?? {})) {
    try {
      if (!ID.test(id)) throw new Error('Its id must be lowercase letters, digits and dashes.');
      providers.set(id, check(given));
    } catch (error) {
      console.error(`providers: "${id}" in providers.json is not used. ${(error as Error).message}`);
    }
  }
  let keys = new Map(
    Object.entries(read(files.secrets)).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && KEY.test(entry[1]),
    ),
  );
  if (unread) {
    // Never its content: one of the two files holds keys.
    console.error(`providers: ${unread} cannot be read, so no provider is used.`);
    providers = new Map();
    keys = new Map();
  }
  let version = 0;

  // Both files are written whole beside the old ones and then renamed, and only then is the change
  // used: one that cannot be written changes nothing.
  function store(nextProviders: Map<string, Entry>, nextKeys: Map<string, string>) {
    if (unread) {
      throw new ProviderError(409, `${unread} cannot be read. Fix or remove it, then restart frencrew.`);
    }
    const written = [
      [files.secrets, Object.fromEntries(nextKeys)],
      [files.providers, { provider: Object.fromEntries(nextProviders) }],
    ] as const;
    for (const [file, content] of written) {
      writeFileSync(`${file}.new`, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
    }
    for (const [file] of written) renameSync(`${file}.new`, file);
    providers = nextProviders;
    keys = nextKeys;
    version++;
  }

  const usable = () => [...providers].filter(([id]) => keys.has(id));
  const toProvider = (id: string, entry: Entry): Provider => ({
    id,
    name: entry.name,
    baseURL: entry.options.baseURL,
    models: Object.entries(entry.models).map(([model, about]) => ({ id: model, name: about.name ?? model })),
    hasKey: keys.has(id),
  });
  const list = () => [...providers].map(([id, entry]) => toProvider(id, entry));

  // Adds a provider, or with `id` changes one. A change without a key keeps the key there is,
  // unless the provider moves to another host, which must not be sent a key meant for the first.
  function save(input: Record<string, unknown>, id?: string) {
    const before = id === undefined ? undefined : providers.get(id);
    if (id !== undefined && !before) throw new ProviderError(404, 'No such provider.');
    const ids =
      Array.isArray(input.models) && input.models.every((m) => typeof m === 'string') ? input.models : [];
    const entry = check({
      name: input.name,
      options: { baseURL: input.baseURL },
      // A name a model was given in the file is kept.
      models: Object.fromEntries(ids.map((model: string) => [model, before?.models[model] ?? {}])),
    });
    const at =
      id ??
      entry.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    if (!ID.test(at)) throw new ProviderError(400, 'The name needs a letter or a digit.');
    if (!before && providers.has(at))
      throw new ProviderError(409, `There is already a provider named ${at}.`);
    if (!before && providers.size >= MAX_PROVIDERS) {
      throw new ProviderError(409, `At most ${MAX_PROVIDERS} providers can be added.`);
    }
    const key = input.key || undefined;
    if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) {
      throw new ProviderError(400, 'The key must be one line without spaces.');
    }
    const host = (of: Entry) => new URL(of.options.baseURL).host;
    if (!key && before && keys.has(at) && host(before) !== host(entry)) {
      throw new ProviderError(400, 'Paste the API key for the new address.');
    }
    if (!key && !(before && keys.has(at))) throw new ProviderError(400, 'Paste its API key.');
    store(new Map(providers).set(at, entry), key ? new Map(keys).set(at, key) : keys);
    return toProvider(at, entry);
  }

  function remove(id: string) {
    if (!providers.has(id)) throw new ProviderError(404, 'No such provider.');
    const [nextProviders, nextKeys] = [new Map(providers), new Map(keys)];
    nextProviders.delete(id);
    nextKeys.delete(id);
    store(nextProviders, nextKeys);
  }

  return {
    list,
    save,
    remove,
    // Goes up with every change, so a running frennn can be told its copy is old.
    version: () => version,
    // What frennn is started with: every provider that has a key, with that key.
    forAgent: () =>
      Object.fromEntries(
        usable().map(([id, entry]) => [
          id,
          { options: { ...entry.options, apiKey: keys.get(id) }, models: entry.models },
        ]),
      ),
    // The models to pick from, each as `provider/model`.
    models: () =>
      usable().flatMap(([id, entry]) =>
        Object.entries(entry.models).map(([model, about]) => ({
          value: `${id}/${model}`,
          name: about.name ?? model,
          description: entry.name,
        })),
      ),
    hosts: () => [...new Set(usable().map(([, entry]) => new URL(entry.options.baseURL).hostname))],
  };
}

export type Providers = ReturnType<typeof createProviders>;

export function providerRoutes(p: Providers) {
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  return new Hono()
    .onError((error, c) => {
      if (error instanceof ProviderError) return c.json({ error: error.message }, error.status);
      console.error(`providers: ${error.message}`);
      return c.json({ error: 'Something went wrong.' }, 500);
    })
    .get('/', (c) => c.json(p.list()))
    .post('/', async (c) => c.json(p.save(await body(c)), 201))
    .put('/:id', async (c) => c.json(p.save(await body(c), c.req.param('id'))))
    .delete('/:id', (c) => {
      p.remove(c.req.param('id'));
      return c.body(null, 204);
    });
}
