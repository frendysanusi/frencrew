// Messages the server sends over the WebSocket.
export type ServerMessage =
  | { type: 'hello' }
  | { type: 'thread'; thread: Thread }
  | { type: 'thread_deleted'; threadId: string }
  | { type: 'item'; threadId: string; item: TimelineItem }
  // Appends `text` to an item's text at offset `at`. A client that isn't at `at` refetches.
  | { type: 'delta'; threadId: string; itemId: string; at: number; text: string };

export type Cli = 'claude' | 'codex';
// What runs a conversation: one of the two CLIs, or frennn for the models of other providers.
export type Harness = Cli | 'frennn';

export type SignInStatus = {
  image: 'missing' | 'building' | 'ready' | 'failed';
  claude: boolean;
  codex: boolean;
  signingIn: Partial<Record<Cli, 'waiting' | 'done' | 'failed'>>;
};

export type SignInStart = { url: string; code?: string };

export type Thread = {
  harness: Harness;
  id: string;
  title: string;
  model: string;
  effort: string | null;
  status: 'working' | 'needs_you' | 'done' | 'failed';
  // `ask`: the agent asks before it acts. `auto`: it asks only for what it judges risky.
  // `full`: it never asks. All three stay inside the sandbox.
  approvals: 'ask' | 'auto' | 'full';
  // Fixed when the thread is created, and enforced by its sandbox.
  files: 'read_write' | 'read_only';
  network: 'open' | 'offline';
  // Set for a Projects thread: the repo it works on and the branch its clone started from.
  projectId: string | null;
  branch: string | null;
  // The automation whose run this is, while that automation exists.
  automationId: string | null;
  // What an automation run found, in one line, once it finished. `archived`: put away, by the
  // run itself when it found nothing, or by the user.
  report: string | null;
  archived: boolean;
  unread: boolean;
  // Its turn can't start until one of the sandboxes is free.
  waiting: boolean;
  // The terminal drives the session: chat is paused until it is closed.
  terminal: boolean;
  updatedAt: number;
};

export type TimelineItem =
  // `queued`: waits for the running turn. `dropped`: was queued and never sent.
  // `files`: names of the attached files, as they are in the workspace's `attachments` folder.
  | { id: string; kind: 'user'; text: string; files?: string[]; state?: 'queued' | 'dropped' }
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
  | { id: string; kind: 'notice'; text: string; error?: boolean }
  // Something the agent waits on: leave to act (`options`) or answers (`questions`).
  // `answer` is what was chosen, and its presence means the request is closed.
  | {
      id: string;
      kind: 'request';
      // The tool card this is about, when it is about one.
      toolId?: string;
      title: string;
      options?: { id: string; name: string; kind: string }[];
      questions?: Question[];
      answer?: string;
    };

export type Question = {
  key: string;
  header?: string;
  text: string;
  multi: boolean;
  options: { label: string; description?: string }[];
};

// `optionId` answers a request for leave. `answers` answers questions, by key, and none is a skip.
export type RequestAnswer = { optionId?: string; answers?: Record<string, string | string[]> };

// `efforts`: the reasoning levels a model takes, when its CLI says so per model.
export type Choice = { value: string; name: string; description?: string; efforts?: string[] };

// The models and reasoning levels a CLI offers. `codex` is there when Codex is signed in, and
// `frennn` when a provider was added.
export type ThreadOptions = {
  models: Choice[];
  efforts: Choice[];
  codex?: { models: Choice[]; efforts: Choice[] };
  frennn?: { models: Choice[]; efforts: Choice[] };
};

export type ThreadDetail = { thread: Thread; items: TimelineItem[] };

// One file of a thread's changes. `from` is its earlier path, when it was renamed.
export type DiffFile = {
  path: string;
  from?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  added: number;
  removed: number;
  // Lines keep their first character: a space, + or -.
  hunks: { header: string; lines: string[] }[];
};

// What a project thread changed since it started. `truncated`: there was more than is shown.
export type Diff = { files: DiffFile[]; truncated: boolean };

// Where a skill applies: in every conversation, only in chosen projects, or nowhere.
export type SkillScope = 'all' | 'projects' | 'off';

// One of the user's own skills. `hiddenBy`: another skill of the same name is used instead,
// frencrew's own or one from the folder named.
export type Skill = {
  name: string;
  description: string;
  scope: SkillScope;
  projectIds: string[];
  hiddenBy?: string;
  // Why no conversation gets it, whatever is chosen for it.
  error?: string;
};

// A folder of skills on this computer. `source`: the GitHub repo it was downloaded from, as
// `owner/repo` or `owner/repo@ref`. `error`: why it cannot be read.
export type SkillFolder = {
  id: string;
  path: string;
  source?: string;
  scope: 'all' | 'off';
  skills: Skill[];
  error?: string;
};

export type Project = { id: string; name: string; path: string };

// A provider frennn can call. `hasKey`: its API key is saved, which is all the browser learns of it.
export type Provider = {
  id: string;
  name: string;
  baseURL: string;
  models: { id: string; name: string }[];
  hasKey: boolean;
};

// A message sent on its own, on `days` (0 = Sunday) at `time` ("HH:MM", this computer's clock).
// Each run is a new thread with these settings. `lastRun`: its thread, or why none was started.
export type Automation = {
  id: string;
  name: string;
  message: string;
  projectId: string | null;
  branch: string | null;
  harness: Harness;
  model: string;
  effort: string | null;
  approvals: 'auto' | 'full';
  files: Thread['files'];
  network: Thread['network'];
  days: number[];
  time: string;
  enabled: boolean;
  lastRun?: { at: number; threadId: string | null; error: string | null };
};

// `runsLeft`: how many more runs may start today, over all automations.
export type Automations = { automations: Automation[]; runsLeft: number };

// A project's local branches. `current` is the one checked out, if any.
export type Branches = { branches: string[]; current: string | null };
