// Messages the server sends over the WebSocket.
export type ServerMessage =
  | { type: 'hello' }
  | { type: 'thread'; thread: Thread }
  | { type: 'thread_deleted'; threadId: string }
  | { type: 'item'; threadId: string; item: TimelineItem }
  // Appends `text` to an item's text at offset `at`. A client that isn't at `at` refetches.
  | { type: 'delta'; threadId: string; itemId: string; at: number; text: string };

// What a conversation's browser shows. `dialog`: a question of the page's own, which holds it up.
// Its `text`: what it suggests, when it asks for some. `stuck`: the page does not answer.
export type BrowserPage = {
  url: string;
  dialog?: { type: string; message: string; text?: string };
  stuck?: true;
};

export type Cli = 'claude' | 'codex';

export type SignInStatus = {
  image: 'missing' | 'building' | 'ready' | 'failed';
  claude: boolean;
  codex: boolean;
  signingIn: Partial<Record<Cli, 'waiting' | 'done' | 'failed'>>;
};

// The versions of the CLIs and their ACP adapters in the sandbox image, by the name of the
// Dockerfile's build argument for each.
export type Versions = { CLAUDE_CODE: string; CLAUDE_ACP: string; CODEX: string; CODEX_ACP: string };

// `installed`: what the image is built with. `previous`: what it was built with before the last
// update, if there was one. `browser`: it has one.
export type SandboxVersions = {
  installed: Versions;
  previous: Versions | null;
  image: SignInStatus['image'];
  browser: boolean;
};

export type SignInStart = { url: string; code?: string };

// One part of the sandbox image and what it weighs. `tool`: one the user added, which can be
// uninstalled, with how often agents ran it and when last.
export type ImagePart = {
  id: string;
  name: string;
  about: string;
  size: number;
  tool: boolean;
  uses?: number;
  lastUsed?: number | null;
};

// What the sandbox image weighs, in bytes, and what of: `size` is the sum of `parts`. `disk`: what
// Docker says it takes on disk, which is more where Docker also keeps a packed copy of it.
// `since`: when the counting of uses began. `size` is null while there is no image to weigh.
export type ImageSize = {
  image: SignInStatus['image'];
  size: number | null;
  disk: number | null;
  parts: ImagePart[];
  // The tools frencrew installs by name that are not installed.
  available: { id: string; name: string; about: string }[];
  since: number | null;
};

// The GitHub plugin. `connected`: frencrew has a GitHub sign-in of its own.
export type GitHubStatus = { connected: boolean; signingIn?: 'waiting' | 'done' | 'failed' };

// A pull request that asks for your review, or an issue assigned to you. `repo`: `owner/name`.
// `projectId` and `dir`: the project whose repo that is, and the repo's place in its folder.
export type GitHubItem = {
  repo: string;
  number: number;
  title: string;
  url: string;
  body: string;
  author: string;
  updatedAt: number;
  // Of a pull request. `fork`: its branch is in another repo.
  pull?: { branch: string; draft: boolean; fork: boolean };
  projectId?: string;
  dir?: string;
};

// `totals`: how many GitHub has of each, which can be more than are listed.
export type GitHubWaiting = {
  connected: boolean;
  pulls: GitHubItem[];
  issues: GitHubItem[];
  totals: { pulls: number; issues: number };
};

export type Thread = {
  // Which CLI runs the conversation.
  harness: Cli;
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
  // What its browser may open: nothing, what runs in the sandbox, or any website.
  browser: 'off' | 'local' | 'any';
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
  // What it last did, in one line: what it asks, the message it works on, how its answer starts,
  // or why it failed.
  activity: string | null;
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

// The models and reasoning levels a CLI offers. `codex` is there when Codex is signed in.
// `browser`: the sandbox has one.
export type ThreadOptions = {
  models: Choice[];
  efforts: Choice[];
  codex?: { models: Choice[]; efforts: Choice[] };
  browser?: boolean;
};

// One limit of a plan, as its CLI reports it: `used` is a percentage, `resetsAt` a time in
// milliseconds, or null when the CLI gave none.
export type Limit = { label: string; used: number; resetsAt: number | null };

// The limits of each CLI that is signed in, and when they were read. `error`: why there are none.
export type PlanUsage = Partial<Record<Cli, { limits: Limit[]; at: number; error?: string }>>;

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

// `remote`: the repo it was cloned from, when it is not a folder of this computer.
export type Project = { id: string; name: string; path: string; remote?: string };

// The folders inside the folder `path` of this computer. `repo`: it holds a git repo.
// `parent` is null at the top.
export type FolderListing = {
  path: string;
  parent: string | null;
  repo: boolean;
  folders: { name: string; path: string; repo: boolean }[];
};

// A message sent on its own, on `days` (0 = Sunday) at `time` ("HH:MM", this computer's clock).
// Each run is a new thread with these settings. `lastRun`: its thread, or why none was started.
export type Automation = {
  id: string;
  name: string;
  message: string;
  projectId: string | null;
  branch: string | null;
  harness: Cli;
  model: string;
  effort: string | null;
  approvals: 'auto' | 'full';
  files: Thread['files'];
  network: Thread['network'];
  browser: Thread['browser'];
  days: number[];
  time: string;
  enabled: boolean;
  lastRun?: { at: number; threadId: string | null; error: string | null };
};

// `runsLeft`: how many more runs may start today, over all automations.
export type Automations = { automations: Automation[]; runsLeft: number };

// One git repo of a project: `dir` is where it is inside the project's folder, '' for the folder itself.
export type ProjectRepo = { dir: string } & Branches;

// A project's local branches. `current` is the one checked out, if any.
export type Branches = { branches: string[]; current: string | null };
