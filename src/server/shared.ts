import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Thread, TimelineItem } from '../shared/types.ts';
import { branchName } from './projects.ts';

// The most a transcript holds. A longer conversation keeps its end.
const MAX = 300_000;
const MAX_LINE = 300;
const INDEX = 'INDEX.md';
const AGENT = { claude: 'Claude', codex: 'Codex' };
const STATUS = { working: 'working', needs_you: 'waiting for the user', done: 'done', failed: 'failed' };

const line = (text: string, most = MAX_LINE) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > most ? `${one.slice(0, most)}…` : one;
};
const when = (thread: Thread) => new Date(thread.updatedAt).toISOString();

// A title as it is named to an agent, between quotes.
export const titleOf = (title: string) => line(title.replaceAll('"', ''), 80);

const tail = (threadId: string) => `-${threadId.replace(/[^0-9a-f]/g, '').slice(0, 8)}.md`;
// The file a conversation is shared as: its title in plain letters, then the start of its id, which
// is what tells it apart. Nothing of a title can name another folder.
export const fileOf = (thread: Pick<Thread, 'id' | 'title'>) =>
  `${branchName(thread.title).slice(0, 40).replace(/-+$/, '') || 'conversation'}${tail(thread.id)}`;

// A conversation as its project's other conversations read it: what was said in full, and one line
// for each thing the agent did, without what it read or wrote.
export function transcript(thread: Thread, items: TimelineItem[]) {
  const agent = AGENT[thread.harness];
  const head = [
    `# ${line(thread.title)}`,
    '',
    `- Status: ${STATUS[thread.status]}`,
    `- Agent: ${agent}, ${thread.model}`,
    ...(thread.branch ? [`- Branch: ${thread.branch}`] : []),
    `- Last change: ${when(thread)}`,
  ].join('\n');
  let body = '';
  let speaker = '';
  let listing = false;
  // `row`: one line of a list, which follows the row before it without a gap.
  const put = (text: string, row = false) => {
    body += `${row && listing ? '\n' : '\n\n'}${text}`;
    listing = row;
  };
  const says = (who: string) => {
    if (speaker !== who) put(`## ${who}`);
    speaker = who;
  };
  for (const item of items) {
    if (item.kind === 'user') {
      // Waiting in the queue, or never sent.
      if (item.state) continue;
      put('## You');
      speaker = 'You';
      put(item.text.trim());
      if (item.files?.length) put(`Attached: ${item.files.join(', ')}`);
    } else if (item.kind === 'assistant') {
      if (!item.text.trim()) continue;
      says(agent);
      put(item.text.trim());
    } else if (item.kind === 'tool') {
      says(agent);
      put(`- ${line(item.title)}${item.status === 'failed' ? ' (failed)' : ''}`, true);
    } else if (item.kind === 'notice') {
      put(`> ${line(item.text)}`);
    } else {
      says(agent);
      // What the browser would type or send is in the question, and is not for other conversations.
      const about = items.find((i) => i.kind === 'tool' && i.id === item.toolId && i.tool === 'browser');
      const title = about?.kind === 'tool' ? about.title : item.title;
      const asked = item.questions?.length ? item.questions.map((q) => q.text).join(' ') : title;
      const answer = item.answer === undefined ? 'no answer yet' : `answer: ${line(item.answer)}`;
      put(`- Asked: ${line(asked)} (${answer})`, true);
    }
  }
  if (body.length > MAX) {
    const end = body.slice(-MAX);
    // From the first whole line of what is left.
    body = `\n\n> The beginning of this conversation was cut. This is its end.\n\n${end.slice(end.indexOf('\n') + 1).trimStart()}`;
  }
  return `${head}${body}\n`;
}

// Keeps a folder per project with one Markdown file per conversation and an index of them: what a
// sandbox of that project is shown, read-only, of the project's other conversations.
export function createShared(root: string) {
  const at = (projectId: string) => {
    if (!/^[\w-]+$/.test(projectId)) throw new Error('that is not the id of a project');
    return join(root, projectId);
  };

  // A sandbox reads the folder as another user, so the folder and its files are open to others.
  // The folder above is what keeps them private: only the user can enter it.
  function folder(projectId: string) {
    const dir = at(projectId);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    return dir;
  }

  // Written beside the file and then moved into its place, so a reader never sees half of one.
  function put(dir: string, name: string, text: string) {
    const temp = join(dir, `.${name}.tmp`);
    writeFileSync(temp, text);
    chmodSync(temp, 0o644);
    renameSync(temp, join(dir, name));
  }

  // Removes a conversation's file, under whatever title it was written. `keep`: the one to leave.
  function drop(projectId: string, threadId: string, keep?: string) {
    const dir = at(projectId);
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (name !== keep && name.endsWith(tail(threadId))) rmSync(join(dir, name), { force: true });
    }
  }

  function write(projectId: string, thread: Thread, items: TimelineItem[]) {
    const name = fileOf(thread);
    put(folder(projectId), name, transcript(thread, items));
    // A conversation that got another title has a file under the old one.
    drop(projectId, thread.id, name);
  }

  function index(projectId: string, threads: Thread[]) {
    const rows = [...threads]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((t) => `- ${fileOf(t)}: "${titleOf(t.title)}", ${STATUS[t.status]}, last change ${when(t)}`);
    const text = [
      '# The conversations of this project',
      '',
      'One file each, newest first. They are read-only, and a conversation may be in the middle of its work.',
      '',
      ...rows,
    ].join('\n');
    put(folder(projectId), INDEX, `${text}\n`);
  }

  const forget = (projectId: string) => rmSync(at(projectId), { recursive: true, force: true });
  const clear = () => rmSync(root, { recursive: true, force: true });

  return { folder, write, index, drop, forget, clear };
}
