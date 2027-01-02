import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

// Only the code leaves this module: the adapter's error text can name the account.
export class AcpError extends Error {
  code: number;
  constructor(code: number) {
    super(`ACP error ${code}`);
    this.code = code;
  }
}

type Message = {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number };
};

export type PermissionRequest = {
  toolCall?: { toolCallId?: unknown; title?: unknown; rawInput?: unknown };
  options: { optionId: string; name?: unknown; kind: string }[];
};
// Questions for the user, as a form: `requestedSchema` describes the fields.
export type FormRequest = { message?: unknown; requestedSchema?: { properties?: Record<string, unknown> } };
export type FormAnswer = { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> };

// Both may take as long as the user does. `withdrawn` aborts if the agent stops waiting first.
export type AcpHandlers = {
  onUpdate: (update: Record<string, unknown>) => void;
  // Resolves to the option to pick, or null to cancel the request.
  onPermission: (
    request: PermissionRequest,
    withdrawn: AbortSignal,
  ) => Promise<string | null> | string | null;
  onQuestion: (request: FormRequest, withdrawn: AbortSignal) => Promise<FormAnswer> | FormAnswer;
};

export type Acp = ReturnType<typeof connectAcp>;

// JSON-RPC over lines, as the ACP adapters speak it on stdin and stdout.
export function connectAcp(
  io: { stdin: Writable; output: Readable; exited: Promise<number> },
  handlers: AcpHandlers,
) {
  let nextId = 1;
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  const send = (message: Message) => io.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  // The agent's requests that wait for the user, by the agent's request id.
  const asked = new Map<number | string, AbortController>();
  // Answers once the handler does, unless the agent withdrew the request or is gone by then.
  function answerLater(id: number | string, work: (withdrawn: AbortSignal) => unknown) {
    const control = new AbortController();
    asked.set(id, control);
    const answer = (message: Message) => {
      asked.delete(id);
      if (!stopped && !control.signal.aborted) send({ id, ...message });
    };
    Promise.resolve()
      .then(() => work(control.signal))
      .then(
        (result) => answer({ result }),
        () => answer({ error: { code: -32603 } }),
      );
  }

  createInterface({ input: io.output }).on('line', (line) => {
    let message: Message;
    try {
      message = JSON.parse(line);
    } catch {
      // Not ours to read, and the parse error would quote the line.
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    // The agent numbers its own requests from 0, so `method` decides, not the id.
    if (message.method !== undefined) {
      if (message.id === undefined) {
        // Every other notification is dropped here. Some carry the account's email.
        if (message.method === 'session/update') {
          const update = (message.params as { update?: Record<string, unknown> } | undefined)?.update;
          if (update) handlers.onUpdate(update);
        } else if (message.method === '$/cancel_request') {
          const { requestId } = (message.params ?? {}) as { requestId?: number | string };
          if (requestId !== undefined) asked.get(requestId)?.abort();
        }
      } else if (message.method === 'session/request_permission') {
        answerLater(message.id, async (withdrawn) => {
          const optionId = await handlers.onPermission(message.params as PermissionRequest, withdrawn);
          return {
            outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId },
          };
        });
      } else if (message.method === 'elicitation/create') {
        answerLater(message.id, (withdrawn) => handlers.onQuestion(message.params as FormRequest, withdrawn));
      } else {
        send({ id: message.id, error: { code: -32601 } });
      }
      return;
    }
    const waiting = typeof message.id === 'number' ? pending.get(message.id) : undefined;
    if (!waiting) return;
    pending.delete(message.id as number);
    if (message.error) waiting.reject(new AcpError(message.error.code ?? 0));
    else waiting.resolve(message.result);
  });

  let stopped = false;
  const closed = io.exited.then(() => {
    stopped = true;
    for (const waiting of pending.values()) waiting.reject(new Error('The agent process stopped.'));
    pending.clear();
  });

  function call<T = Record<string, unknown>>(method: string, params: object): Promise<T> {
    return new Promise((resolve, reject) => {
      // Nothing would ever answer, or reject, a call made after the exit.
      if (stopped) return reject(new Error('The agent process stopped.'));
      const id = nextId++;
      pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      send({ id, method, params });
    });
  }

  // For messages the agent doesn't answer, such as `session/cancel`.
  function notify(method: string, params: object) {
    if (!stopped) send({ method, params });
  }

  return { call, notify, closed };
}
