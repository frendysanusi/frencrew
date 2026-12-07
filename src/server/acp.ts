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

export type PermissionRequest = { options: { optionId: string; kind: string }[] };

export type AcpHandlers = {
  onUpdate: (update: Record<string, unknown>) => void;
  // Returns the option to pick, or null to cancel the request.
  onPermission: (request: PermissionRequest) => string | null;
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
        }
      } else if (message.method === 'session/request_permission') {
        const optionId = handlers.onPermission(message.params as PermissionRequest);
        send({
          id: message.id,
          result: {
            outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId },
          },
        });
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
