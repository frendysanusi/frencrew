// Messages the server sends over the WebSocket.
export type ServerMessage =
  | { type: 'hello' }
  | { type: 'thread'; thread: Thread }
  | { type: 'thread_deleted'; threadId: string }
  | { type: 'item'; threadId: string; item: TimelineItem }
  // Appends `text` to an item's text at offset `at`. A client that isn't at `at` refetches.
  | { type: 'delta'; threadId: string; itemId: string; at: number; text: string };

export type Cli = 'claude' | 'codex';

export type SignInStatus = {
  image: 'missing' | 'building' | 'ready' | 'failed';
  claude: boolean;
  codex: boolean;
  signingIn: Partial<Record<Cli, 'waiting' | 'done' | 'failed'>>;
};

export type SignInStart = { url: string; code?: string };

export type Thread = {
  id: string;
  title: string;
  model: string;
  effort: string | null;
  status: 'working' | 'needs_you' | 'done' | 'failed';
  unread: boolean;
  // Its turn can't start until one of the sandboxes is free.
  waiting: boolean;
  updatedAt: number;
};

export type TimelineItem =
  // `queued`: waits for the running turn. `dropped`: was queued and never sent.
  | { id: string; kind: 'user'; text: string; state?: 'queued' | 'dropped' }
  | { id: string; kind: 'assistant'; text: string }
  | {
      id: string;
      kind: 'tool';
      title: string;
      // What the tool does, as ACP names it: read, edit, execute, search…
      tool: string;
      status: 'pending' | 'in_progress' | 'completed' | 'failed';
      input?: string;
      text?: string;
      output?: string;
      diffs?: { path: string; oldText: string | null; newText: string }[];
    }
  | { id: string; kind: 'notice'; text: string; error?: boolean };

export type Choice = { value: string; name: string; description?: string };

export type ThreadOptions = { models: Choice[]; efforts: Choice[] };

export type ThreadDetail = { thread: Thread; items: TimelineItem[] };
