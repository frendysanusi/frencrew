import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  path: text('path').notNull().unique(),
  // Where the repo was cloned from, for a project that is not a folder of the user's: then `path`
  // is frencrew's own clone of it.
  remote: text('remote'),
  createdAt: createdAt(),
});

export const automations = sqliteTable('automations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  message: text('message').notNull(),
  space: text('space', { enum: ['projects', 'assistant'] }).notNull(),
  projectId: text('project_id').references(() => projects.id),
  model: text('model').notNull(),
  // What each run's thread starts with. An automation never asks first: nobody is there to answer.
  harness: text('harness', { enum: ['claude', 'codex'] })
    .notNull()
    .default('claude'),
  effort: text('effort'),
  approvals: text('approvals', { enum: ['auto', 'full'] })
    .notNull()
    .default('auto'),
  files: text('files', { enum: ['read_only', 'read_write'] })
    .notNull()
    .default('read_write'),
  network: text('network', { enum: ['open', 'offline'] })
    .notNull()
    .default('open'),
  // What the browser may open. It is there only when the image has one.
  browser: text('browser', { enum: ['off', 'local', 'any'] })
    .notNull()
    .default('local'),
  // The project branch each run clones. Null outside Projects.
  branch: text('branch'),
  // Days of the week as numbers, 0 = Sunday, e.g. "1,2,3,4,5".
  days: text('days').notNull(),
  // Local time on the host, "HH:MM".
  time: text('time').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: createdAt(),
});

// One row per run, written before its thread is started. A row with no `error` counts toward the
// day's cap, whatever became of its thread or its automation since.
export const automationRuns = sqliteTable(
  'automation_runs',
  {
    id: text('id').primaryKey(),
    automationId: text('automation_id').references(() => automations.id, { onDelete: 'set null' }),
    // The local date and time it was due, "YYYY-MM-DD HH:MM". Null for Run now.
    due: text('due'),
    threadId: text('thread_id').references(() => threads.id, { onDelete: 'set null' }),
    // Why no thread was started.
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('automation_runs_due').on(t.automationId, t.due)],
);

export const threads = sqliteTable('threads', {
  id: text('id').primaryKey(),
  space: text('space', { enum: ['projects', 'assistant'] }).notNull(),
  projectId: text('project_id').references(() => projects.id),
  automationId: text('automation_id').references(() => automations.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  model: text('model').notNull(),
  // Reasoning level, as the CLI names it. Null means the CLI's default.
  effort: text('effort'),
  harness: text('harness', { enum: ['claude', 'codex'] }).notNull(),
  status: text('status', { enum: ['working', 'needs_you', 'done', 'failed'] })
    .notNull()
    .default('done'),
  files: text('files', { enum: ['read_only', 'read_write'] })
    .notNull()
    .default('read_write'),
  network: text('network', { enum: ['open', 'offline'] })
    .notNull()
    .default('open'),
  // What the browser may open. It is there only when the image has one.
  browser: text('browser', { enum: ['off', 'local', 'any'] })
    .notNull()
    .default('local'),
  approvals: text('approvals', { enum: ['ask', 'auto', 'full'] })
    .notNull()
    .default('ask'),
  // Changed since it was last opened.
  unread: integer('unread', { mode: 'boolean' }).notNull().default(false),
  // An automation run's result in one line, and whether the run was put away.
  report: text('report'),
  archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
  // The CLI's own session id, used to resume.
  sessionId: text('session_id'),
  // The project branch the thread's clone started from. Null outside Projects, and in a project
  // that is a folder of several repos: `thread_repos` has each one's.
  branch: text('branch'),
  createdAt: createdAt(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date()),
});

// The repos cloned into a project thread's workspace. `dir`: where the repo is inside the project's
// folder and inside the workspace, '' when the project's folder is the repo.
export const threadRepos = sqliteTable(
  'thread_repos',
  {
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    dir: text('dir').notNull(),
    // The branch the clone started from.
    branch: text('branch').notNull(),
    // The commit that branch was at when the clone was made: what the thread's changes are measured from.
    baseCommit: text('base_commit'),
    // The newest commit of that branch the clone was given since, once the branch moved in the repo.
    syncedCommit: text('synced_commit'),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.dir] })],
);

// How often the agents ran each tool of the sandbox image, over every conversation there was.
// The row with an empty `tool` only says since when this is counted.
export const toolUses = sqliteTable('tool_uses', {
  tool: text('tool').primaryKey(),
  count: integer('count').notNull().default(0),
  lastUsed: integer('last_used', { mode: 'timestamp_ms' }),
});

// Append-only timeline log. `seq` only goes up within a thread.
export const events = sqliteTable(
  'events',
  {
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    itemId: text('item_id').notNull(),
    kind: text('kind').notNull(),
    data: text('data', { mode: 'json' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.seq] })],
);

// A folder of the user's own skills. `scope` is what a skill found in it starts with.
// `source`: the GitHub repo it was downloaded from, `owner/repo` or `owner/repo@ref`.
export const skillFolders = sqliteTable('skill_folders', {
  id: text('id').primaryKey(),
  path: text('path').notNull().unique(),
  source: text('source'),
  scope: text('scope', { enum: ['all', 'off'] })
    .notNull()
    .default('all'),
  createdAt: createdAt(),
});

// Where a skill applies, once that was chosen for it: everywhere, in the projects of
// `skill_projects`, or nowhere. A skill with no row follows its folder.
export const skills = sqliteTable(
  'skills',
  {
    folderId: text('folder_id')
      .notNull()
      .references(() => skillFolders.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    scope: text('scope', { enum: ['all', 'projects', 'off'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.folderId, t.name] })],
);

export const skillProjects = sqliteTable(
  'skill_projects',
  {
    folderId: text('folder_id')
      .notNull()
      .references(() => skillFolders.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.folderId, t.name, t.projectId] })],
);
