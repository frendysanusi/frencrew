import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { runTurn, type Turn } from './loop.ts';
import type { Message, Provider } from './provider.ts';
import { findSkills } from './tools.ts';

type Session = {
  id: string;
  root: string;
  file: string;
  messages: Message[];
  // As `provider/model`.
  model: string;
  // Tools the user allowed for the rest of the session.
  // simplification: Always allow covers every later call of the tool, so for `bash` every command.
  always: Set<string>;
  running?: AbortController;
};

class RpcError extends Error {
  code: number;
  constructor(code: number) {
    super(`error ${code}`);
    this.code = code;
  }
}
const INVALID = -32602;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ASK = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];

// The agent side of ACP, as JSON-RPC lines: what frencrew's server talks to in a thread's sandbox.
// `home` keeps each session's conversation, so that a new sandbox can resume it.
export function serve(
  input: Readable,
  output: Writable,
  { home, ...asking }: { home: string } & Pick<Turn, 'fetch' | 'wait'>,
) {
  const folder = join(home, '.frennn', 'sessions');
  const sessions = new Map<string, Session>();
  let providers: Record<string, Provider> = {};
  let nextId = 0;
  const asked = new Map<number, (result: unknown) => void>();
  const send = (message: object) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

  const models = () =>
    Object.entries(providers).flatMap(([id, provider]) =>
      Object.entries(provider.models ?? {}).map(([model, about]) => ({
        value: `${id}/${model}`,
        name: String((about as { name?: unknown } | null)?.name ?? model),
      })),
    );
  const options = (session: Session) => ({
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: session.model,
        options: models(),
      },
    ],
  });
  function need(params: Record<string, unknown>) {
    const session = sessions.get(String(params.sessionId));
    if (!session) throw new RpcError(INVALID);
    return session;
  }
  async function open(id: string, params: Record<string, unknown>, messages: Message[]) {
    const root = await realpath(String(params.cwd));
    const session: Session = {
      id,
      root,
      file: join(folder, `${id}.jsonl`),
      messages,
      model: models()[0]?.value ?? '',
      always: new Set(),
    };
    sessions.set(id, session);
    return session;
  }

  // Resolves to whether the user allowed the call. Stop is a no.
  function permit(session: Session, signal: AbortSignal, call: { id: string; tool: string; title: string }) {
    if (session.always.has(call.tool)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const id = nextId++;
      const stopped = () => {
        asked.delete(id);
        resolve(false);
      };
      signal.addEventListener('abort', stopped, { once: true });
      asked.set(id, (result) => {
        signal.removeEventListener('abort', stopped);
        const { outcome } = (result ?? {}) as { outcome?: { outcome?: unknown; optionId?: unknown } };
        const picked = outcome?.outcome === 'selected' ? outcome.optionId : undefined;
        if (picked === 'always') session.always.add(call.tool);
        resolve(picked === 'allow' || picked === 'always');
      });
      send({
        id,
        method: 'session/request_permission',
        params: { sessionId: session.id, toolCall: { toolCallId: call.id, title: call.title }, options: ASK },
      });
    });
  }

  const methods: Record<string, (params: Record<string, unknown>) => unknown> = {
    initialize(params) {
      // The providers and their keys arrive here, over stdin, and are kept in memory only.
      const given = (params._meta as { provider?: Record<string, Provider> } | undefined)?.provider;
      if (given && typeof given === 'object') providers = given;
      return {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
        agentInfo: { name: 'frennn', version: '0' },
      };
    },
    async 'session/new'(params) {
      mkdirSync(folder, { recursive: true });
      const session = await open(randomUUID(), params, []);
      return { sessionId: session.id, ...options(session) };
    },
    async 'session/resume'(params) {
      const id = String(params.sessionId);
      if (!ID.test(id)) throw new RpcError(INVALID);
      let saved: string;
      try {
        saved = readFileSync(join(folder, `${id}.jsonl`), 'utf8');
      } catch {
        throw new RpcError(-32002);
      }
      const kept = saved
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Message];
          } catch {
            // The last line, when the sandbox stopped while it was being written.
            return [];
          }
        });
      // A sandbox that stopped in the middle of a turn left calls without an answer, which a
      // provider refuses. Each gets one here, and is not run again.
      const messages: Message[] = [];
      for (let at = 0; at < kept.length; at++) {
        const message = kept[at] as Message;
        messages.push(message);
        if (message.role !== 'assistant') continue;
        const answered = new Set<string>();
        for (let next = kept[at + 1]; next?.role === 'tool'; next = kept[at + 1]) {
          messages.push(next);
          answered.add(next.tool_call_id);
          at++;
        }
        for (const call of message.tool_calls ?? []) {
          if (!answered.has(call.id)) {
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: 'Interrupted before it finished.',
            });
          }
        }
      }
      return options(await open(id, params, messages));
    },
    'session/set_config_option'(params) {
      const session = need(params);
      if (params.configId !== 'model' || !models().some((m) => m.value === params.value)) {
        throw new RpcError(INVALID);
      }
      session.model = params.value as string;
      return options(session);
    },
    // The server decides what needs asking, so there is nothing to switch here.
    'session/set_mode': (params) => {
      need(params);
      return {};
    },
    async 'session/prompt'(params) {
      const session = need(params);
      if (session.running) throw new RpcError(-32600);
      const at = session.model.indexOf('/');
      const provider = providers[session.model.slice(0, at)];
      if (!provider) throw new RpcError(INVALID);
      const save = (message: Message) => {
        session.messages.push(message);
        appendFileSync(session.file, `${JSON.stringify(message)}\n`);
      };
      const parts = Array.isArray(params.prompt)
        ? (params.prompt as { type?: unknown; text?: unknown }[])
        : [];
      save({
        role: 'user',
        content: parts
          .flatMap((p) => (p.type === 'text' && typeof p.text === 'string' ? [p.text] : []))
          .join('\n'),
      });
      const running = new AbortController();
      session.running = running;
      try {
        const ended = await runTurn({
          ...asking,
          provider,
          model: session.model.slice(at + 1),
          messages: session.messages,
          root: session.root,
          skills: await findSkills(join(home, '.frennn', 'skills')),
          signal: running.signal,
          save,
          update: (update) => send({ method: 'session/update', params: { sessionId: session.id, update } }),
          permit: (call) => permit(session, running.signal, call),
        });
        // ACP has no stop reason for a turn its provider failed, so that is said beside one.
        return ended === 'failed'
          ? { stopReason: 'end_turn', _meta: { failed: true } }
          : { stopReason: ended };
      } finally {
        delete session.running;
      }
    },
    'session/cancel'(params) {
      sessions.get(String(params.sessionId))?.running?.abort();
    },
  };

  createInterface({ input }).on('line', (line) => {
    let message: {
      id?: number | string;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    const { id, method } = message;
    if (method === undefined) {
      // An answer to a request of ours. An error counts as no leave.
      const answer = typeof id === 'number' ? asked.get(id) : undefined;
      asked.delete(id as number);
      answer?.(message.result);
      return;
    }
    const handler = Object.hasOwn(methods, method) ? methods[method] : undefined;
    Promise.resolve()
      .then(() => {
        if (!handler) throw new RpcError(-32601);
        return handler(message.params ?? {});
      })
      .then(
        (result) => id !== undefined && send({ id, result: result ?? {} }),
        (error) =>
          id !== undefined && send({ id, error: { code: error instanceof RpcError ? error.code : -32603 } }),
      );
  });
}
