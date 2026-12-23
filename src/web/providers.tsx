import { Pencil, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { Provider } from '../shared/types.ts';
import { api } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { primary, secondary } from './signin.tsx';

const input = 'rounded-lg border border-input bg-background/60 px-3 py-2 text-sm font-normal';
const icon =
  'shrink-0 cursor-pointer rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50';

// The providers whose models frennn runs: where each is, its key and its models.
export function ProvidersSection() {
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [editing, setEditing] = useState<Provider | 'new' | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(
    () => api<Provider[]>('GET', '/api/providers').then(setProviders, (e: Error) => setError(e.message)),
    [],
  );
  useEffect(() => void load(), [load]);

  const remove = async (provider: Provider) => {
    const sure = await confirmAction({
      title: `Remove ${provider.name}?`,
      text: 'Its key is deleted. Conversations that use its models can no longer continue.',
      action: 'Remove',
      destructive: true,
    });
    if (!sure) return;
    if (editing !== 'new' && editing?.id === provider.id) setEditing(null);
    setError('');
    await api('DELETE', `/api/providers/${provider.id}`).catch((e: Error) => setError(e.message));
    await load();
  };

  return (
    <section aria-label="Providers" className="mt-10">
      <div className="mb-1 flex items-center justify-between gap-4">
        <h2 className="font-medium">Providers</h2>
        {!editing && (
          <button type="button" className={secondary} onClick={() => setEditing('new')}>
            Add a provider
          </button>
        )}
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        Models from other providers, free ones included, run through frennn. A provider needs an
        OpenAI-compatible API and your own key, which stays on this computer.
      </p>
      {editing && (
        <ProviderForm
          // A provider may itself be named "new".
          key={editing === 'new' ? 'add' : `edit ${editing.id}`}
          provider={editing === 'new' ? undefined : editing}
          onDone={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
      {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
      {providers?.length === 0 && !editing && (
        <p className="text-sm text-muted-foreground">No providers yet.</p>
      )}
      {!!providers?.length && (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs">
          {providers.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{p.name}</div>
                <div className="truncate text-sm text-muted-foreground">
                  {p.baseURL} · {p.models.length === 1 ? '1 model' : `${p.models.length} models`}
                </div>
                <div className="mt-1.5 flex items-center gap-1.5 text-sm">
                  <span
                    aria-hidden
                    className={`size-1.5 shrink-0 rounded-full ${p.hasKey ? 'bg-green-500' : 'bg-muted-foreground/40'}`}
                  />
                  {p.hasKey ? 'Key saved' : 'No key, so its models are not offered'}
                </div>
              </div>
              <button
                type="button"
                className={icon}
                title="Edit"
                aria-label={`Edit ${p.name}`}
                onClick={() => setEditing(p)}
              >
                <Pencil size={16} />
              </button>
              <button
                type="button"
                className={icon}
                title="Remove"
                aria-label={`Remove ${p.name}`}
                onClick={() => void remove(p)}
              >
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ProviderForm({ provider, onDone }: { provider?: Provider; onDone: () => void }) {
  const [name, setName] = useState(provider?.name ?? '');
  const [baseURL, setBaseURL] = useState(provider?.baseURL ?? '');
  const [key, setKey] = useState('');
  const [models, setModels] = useState(provider?.models.map((m) => m.id).join('\n') ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = models.split('\n').flatMap((line) => line.trim() || []);
  const ready = name.trim() && baseURL.trim() && ids.length > 0 && (key || provider?.hasKey);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(provider ? 'PUT' : 'POST', `/api/providers${provider ? `/${provider.id}` : ''}`, {
        name,
        baseURL,
        key,
        models: ids,
      });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="mb-4 flex flex-col gap-4 rounded-xl border bg-card/80 p-5 shadow-xs">
      <div className="text-sm font-medium">{provider ? `Edit ${provider.name}` : 'New provider'}</div>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Name
        <input
          className={input}
          placeholder="OpenRouter"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Base URL
        <input
          className={`${input} font-mono`}
          placeholder="https://openrouter.ai/api/v1"
          spellCheck={false}
          value={baseURL}
          onChange={(e) => setBaseURL(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        API key
        <input
          type="password"
          autoComplete="off"
          className={`${input} font-mono`}
          placeholder={provider?.hasKey ? 'Saved. Type a new one to replace it.' : 'sk-…'}
          value={key}
          onChange={(e) => setKey(e.target.value.trim())}
        />
        <span className="font-normal text-muted-foreground">
          Kept in a file only you can read, and never shown again.
        </span>
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Models
        <textarea
          className={`${input} min-h-24 font-mono`}
          placeholder={'meta-llama/llama-3.3-70b-instruct:free\nqwen/qwen3-coder:free'}
          spellCheck={false}
          value={models}
          onChange={(e) => setModels(e.target.value)}
        />
        <span className="font-normal text-muted-foreground">
          One model id on each line, as the provider writes it. Pick models that can call tools.
        </span>
      </label>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className={primary} disabled={busy || !ready}>
          {provider ? 'Save' : 'Add provider'}
        </button>
      </div>
    </form>
  );
}
