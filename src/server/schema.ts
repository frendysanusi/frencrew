import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  path: text('path').notNull().unique(),
  createdAt: createdAt(),
});

export const automations = sqliteTable('automations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  message: text('message').notNull(),
  space: text('space', { enum: ['projects', 'assistant'] }).notNull(),
  projectId: text('project_id').references(() => projects.id),
  model: text('model').notNull(),
  // Days of the week as numbers, 0 = Sunday, e.g. "1,2,3,4,5".
  days: text('days').notNull(),
  // Local time on the host, "HH:MM".
  time: text('time').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: createdAt(),
});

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
  approvals: text('approvals', { enum: ['ask', 'auto', 'full'] })
    .notNull()
    .default('ask'),
  // Changed since it was last opened.
  unread: integer('unread', { mode: 'boolean' }).notNull().default(false),
  // The CLI's own session id, used to resume.
  sessionId: text('session_id'),
  // The project branch the thread's clone started from. Null outside Projects.
  branch: text('branch'),
  // The commit that branch was at when the clone was made: what the thread's changes are measured from.
  baseCommit: text('base_commit'),
  createdAt: createdAt(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date()),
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
export const skillFolders = sqliteTable('skill_folders', {
  id: text('id').primaryKey(),
  path: text('path').notNull().unique(),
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
