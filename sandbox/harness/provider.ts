import { randomUUID } from 'node:crypto';

export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
// One entry of the config's `provider`, in OpenCode's shape.
export type Provider = { options?: { baseURL?: string; apiKey?: string }; models?: Record<string, unknown> };

// Its message is written for the user and shown in the conversation.
export class ProviderError extends Error {}

const MAX_WAIT_MS = 30_000;

export type Asking = {
  signal: AbortSignal;
  onText: (text: string) => void;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<unknown>;
};

// One streamed answer from an OpenAI-compatible chat completions endpoint.
export async function complete(
  provider: Provider,
  model: string,
  messages: Message[],
  tools: object[],
  { signal, onText, fetch: send = fetch, wait = (ms) => new Promise((done) => setTimeout(done, ms)) }: Asking,
) {
  const { baseURL, apiKey } = provider.options ?? {};
  if (!baseURL) throw new ProviderError('This provider has no base URL.');
  // A provider may quote the key it was sent, and what it says is shown and kept.
  const clean = (said: string) => (apiKey ? said.replaceAll(apiKey, '(key)') : said);
  const ask = () =>
    send(`${baseURL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify({ model, messages, stream: true, ...(tools.length && { tools }) }),
    });
  let res = await ask();
  if (res.status === 429) {
    // Free models are rate limited by the minute, so one wait is often enough.
    const seconds = Number(res.headers.get('retry-after'));
    await Promise.race([
      wait(Math.min(seconds > 0 ? seconds * 1000 : 5000, MAX_WAIT_MS)),
      new Promise((_, stop) => signal.addEventListener('abort', () => stop(signal.reason), { once: true })),
    ]);
    res = await ask();
  }
  if (!res.ok || !res.body) {
    const said = clean(await res.text().catch(() => '')).slice(0, 500);
    throw new ProviderError(
      res.status === 429
        ? `The provider's request limit is reached (429). Try again later. ${said}`
        : `The provider answered ${res.status}. ${said}`,
    );
  }

  let content = '';
  const calls: ToolCall[] = [];
  let pending = '';
  let cut = false;
  for await (const piece of res.body.pipeThrough(new TextDecoderStream())) {
    pending += piece;
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(line.slice(5));
      } catch {
        // `[DONE]`, and keep-alive lines some providers send.
        continue;
      }
      const failed = (chunk.error as { message?: unknown } | undefined)?.message;
      if (chunk.error)
        throw new ProviderError(`The provider stopped: ${clean(String(failed ?? 'no reason given'))}`);
      const choice = (
        chunk.choices as { delta?: Record<string, unknown>; finish_reason?: unknown }[] | undefined
      )?.[0];
      if (choice?.finish_reason === 'length') cut = true;
      const delta = choice?.delta;
      // A refusal comes in a field of its own, and is the answer.
      for (const said of [delta?.content, delta?.refusal]) {
        if (typeof said !== 'string' || !said) continue;
        content += said;
        onText(said);
      }
      // A call arrives in pieces: its id and name once, its arguments a few characters at a time.
      for (const part of (delta?.tool_calls as Record<string, unknown>[] | undefined) ?? []) {
        const at = typeof part.index === 'number' ? part.index : 0;
        calls[at] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
        const call = calls[at];
        const fn = part.function as { name?: unknown; arguments?: unknown } | undefined;
        if (typeof part.id === 'string') call.id = part.id;
        if (typeof fn?.name === 'string') call.function.name += fn.name;
        if (typeof fn?.arguments === 'string') call.function.arguments += fn.arguments;
      }
    }
  }
  if (cut) {
    // A call that was cut off has half its arguments, so none is run.
    const note = "\n\n(Cut off at the model's length limit.)";
    onText(note);
    return { content: content + note, toolCalls: [] };
  }
  const toolCalls = calls.filter(Boolean);
  for (const call of toolCalls) call.id ||= randomUUID();
  return { content, toolCalls };
}
