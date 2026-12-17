import { GitBranchPlus, LoaderCircle, MessageSquarePlus, Pencil, RefreshCw, X } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { Diff, DiffFile } from '../shared/types.ts';
import { api } from './client.ts';
import { type Comment, type Place, places, sameLine, shellWord, useReview } from './review.ts';

const LABEL = { added: 'new', deleted: 'deleted', renamed: 'renamed', modified: '' };
const tint = (line: string) =>
  line[0] === '+'
    ? 'bg-green-500/15'
    : line[0] === '-'
      ? 'bg-red-500/15'
      : line[0] === '\\'
        ? 'text-muted-foreground'
        : '';

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono text-xs">
      <span className="text-green-700 dark:text-green-400">+{added}</span>{' '}
      <span className="text-red-700 dark:text-red-400">−{removed}</span>
    </span>
  );
}

// Where a comment is written or changed. Ctrl+Enter saves, Escape leaves.
function Editor(props: {
  body: string;
  onChange: (body: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { body } = props;
  const save = () => body.trim() && props.onSave();
  return (
    <div className="flex flex-col gap-2 font-sans">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: opened by the click that asked to write here
        autoFocus
        value={body}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save();
          if (event.key === 'Escape') props.onCancel();
        }}
        rows={3}
        aria-label="Comment"
        placeholder="What should change here?"
        className="w-full resize-y rounded-md border border-border bg-background p-2 text-sm"
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={!body.trim()}
          className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
        >
          Save comment
        </button>
        <button
          type="button"
          onClick={props.onCancel}
          className="rounded-md px-2 py-1 text-xs hover:bg-muted"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// A saved comment, with what it is about when that is not shown above it.
function Saved(props: { comment: Comment; about?: boolean; onEdit?: () => void; onRemove: () => void }) {
  const { comment } = props;
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-background p-2 font-sans text-sm">
      <div className="min-w-0 flex-1">
        {props.about && (
          <p className="truncate font-mono text-xs text-muted-foreground">
            {comment.path}, {comment.side === 'old' ? 'removed line' : 'line'} {comment.line}:{' '}
            {comment.code.trim()}
          </p>
        )}
        <p className="whitespace-pre-wrap break-words">{comment.body}</p>
      </div>
      {props.onEdit && (
        <button
          type="button"
          onClick={props.onEdit}
          aria-label="Edit comment"
          title="Edit"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Pencil size={13} />
        </button>
      )}
      <button
        type="button"
        onClick={props.onRemove}
        aria-label="Remove comment"
        title="Remove"
        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X size={13} />
      </button>
    </div>
  );
}

function FileDiff({ file, threadId, comments }: { file: DiffFile; threadId: string; comments: Comment[] }) {
  const { put, drop } = useReview();
  // The line being written on, what is written so far, and the comment being changed, if it is one.
  // Kept here, above the lines, so that reading the diff again does not lose it.
  const [writing, setWriting] = useState<{ place: Place; body: string; comment?: Comment } | null>(null);
  const where = file.hunks.map(places);
  const editor = writing && (
    <Editor
      body={writing.body}
      onChange={(body) => setWriting({ ...writing, body })}
      onCancel={() => setWriting(null)}
      onSave={() => {
        const { side, line, code, near } = writing.place;
        put(threadId, {
          id: writing.comment?.id ?? crypto.randomUUID(),
          path: file.path,
          from: file.from,
          side,
          line,
          code,
          near,
          body: writing.body.trim(),
        });
        setWriting(null);
      }}
    />
  );
  const at = (place: Place) => (other: Place) =>
    sameLine({ ...place, path: file.path }, { ...other, path: file.path });
  return (
    <details open className="rounded-md border border-border">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm">
        <span className="min-w-0 truncate font-mono text-xs" title={file.path}>
          {file.from && <span className="text-muted-foreground">{file.from} → </span>}
          {file.path}
        </span>
        {LABEL[file.status] && (
          <span className="shrink-0 rounded bg-muted px-1.5 text-xs text-muted-foreground">
            {LABEL[file.status]}
          </span>
        )}
        <span className="ml-auto" />
        <Counts added={file.added} removed={file.removed} />
      </summary>
      {file.binary ? (
        <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
          Binary file, not shown.
        </p>
      ) : file.hunks.length === 0 ? (
        <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
          No changes to its content.
        </p>
      ) : (
        <div className="@container overflow-x-auto border-t border-border font-mono text-xs leading-5">
          {/* As wide as the longest line, so a tint reaches the end of every line when scrolled. */}
          <div className="w-max min-w-full">
            {writing && !where.flat().some((place) => place && at(place)(writing.place)) && (
              <div className="sticky left-0 flex w-[min(40rem,100cqw)] flex-col gap-2 p-2">
                <p className="font-sans text-xs text-muted-foreground">
                  {writing.place.side === 'old' ? 'Removed line' : 'Line'} {writing.place.line} has changed
                  since you started writing. Your comment is still sent.
                </p>
                {editor}
              </div>
            )}
            {file.hunks.map((hunk, number) => {
              const here = where[number] ?? [];
              return (
                <div key={hunk.header}>
                  <div className="bg-muted px-3 text-muted-foreground">{hunk.header}</div>
                  {hunk.lines.map((line, index) => {
                    const place = here[index];
                    const saved = place ? comments.filter(at(place)) : [];
                    const open = place && writing && at(place)(writing.place) ? writing : null;
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: lines of a hunk never reorder
                      <div key={index}>
                        <div className={`group flex ${tint(line)}`}>
                          {place ? (
                            <button
                              type="button"
                              onClick={() => setWriting({ place, body: '' })}
                              aria-label={`Comment on ${place.side === 'old' ? 'removed line' : 'line'} ${place.line}`}
                              title="Comment on this line"
                              className="sticky left-0 flex w-12 shrink-0 select-none items-center justify-end gap-1 bg-background/80 pr-2 text-muted-foreground hover:text-foreground"
                            >
                              <MessageSquarePlus
                                size={12}
                                aria-hidden
                                className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                              />
                              {place.line}
                            </button>
                          ) : (
                            <span className="sticky left-0 w-12 shrink-0 bg-background/80" />
                          )}
                          <span className="whitespace-pre px-2">{line || ' '}</span>
                        </div>
                        {(saved.length > 0 || open) && (
                          // As wide as what is in view, and stays there when a long line is scrolled sideways.
                          <div className="sticky left-0 flex w-[min(40rem,100cqw)] flex-col gap-2 py-2 pl-12 pr-2">
                            {saved
                              .filter((comment) => comment.id !== open?.comment?.id)
                              .map((comment) => (
                                <Saved
                                  key={comment.id}
                                  comment={comment}
                                  onEdit={() => setWriting({ place: comment, comment, body: comment.body })}
                                  onRemove={() => drop(threadId, comment.id)}
                                />
                              ))}
                            {open && editor}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </details>
  );
}

// Asks for a branch name and a commit message, and has the work added to the repo under them.
// `ready`: what is shown below is the work as it is now.
function Bring(props: { threadId: string; title: string; ready: boolean; onClose: () => void }) {
  // Both start from a suggestion: a name the repo does not have, and what the agent wrote on its commits.
  const [branch, setBranch] = useState('');
  const [message, setMessage] = useState('');
  const [suggested, setSuggested] = useState(false);
  // Asked for once per opening: a title that changes meanwhile must not undo what was typed.
  const title = useRef(props.title);
  useEffect(() => {
    api<{ branch: string; message: string }>('GET', `/api/threads/${props.threadId}/bring`)
      .catch(() => ({ branch: '', message: title.current }))
      .then((draft) => {
        setBranch(draft.branch);
        setMessage(draft.message);
        setSuggested(true);
      });
  }, [props.threadId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState('');
  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const done = await api<{ branch: string }>('POST', `/api/threads/${props.threadId}/bring`, {
        branch,
        message,
      });
      setMade(done.branch);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const field = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';
  if (made) {
    return (
      <section
        aria-label="Bring to my repo"
        className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
      >
        <p>
          Branch <code className="rounded bg-muted px-1 font-mono text-xs">{made}</code> is in your repo, with
          these changes as one commit. Nothing else there was touched.
        </p>
        <p className="text-muted-foreground">
          To use it:{' '}
          <code className="rounded bg-muted px-1 font-mono text-xs">git switch {shellWord(made)}</code>
        </p>
        <button
          type="button"
          onClick={props.onClose}
          className="self-start rounded-md px-2 py-1 text-xs hover:bg-muted"
        >
          Done
        </button>
      </section>
    );
  }
  if (!suggested)
    return <p className="text-sm text-muted-foreground">Preparing a branch name and a message…</p>;
  return (
    <form
      onSubmit={create}
      aria-label="Bring to my repo"
      className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
    >
      <p className="text-muted-foreground">
        Adds a new branch to your repo holding the changes below as one commit. Your files, your checked-out
        branch and your other branches are not touched. The name and the message are suggestions: change them
        as you like.
      </p>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium">Branch name</span>
        <input
          // biome-ignore lint/a11y/noAutofocus: opened by the click that asked for this form
          autoFocus
          value={branch}
          onChange={(event) => setBranch(event.target.value)}
          onFocus={(event) => event.target.select()}
          placeholder="A name that is not in the repo yet"
          spellCheck={false}
          className={`${field} font-mono`}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium">Commit message</span>
        <textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          rows={3}
          className={`${field} resize-y`}
        />
      </label>
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={busy || !props.ready || !branch.trim() || !message.trim()}
          title={props.ready ? undefined : 'Wait until the changes below are up to date.'}
          className="flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
        >
          {busy && <LoaderCircle size={12} className="animate-spin" />}
          Create branch
        </button>
        <button
          type="button"
          onClick={props.onClose}
          disabled={busy}
          className="rounded-md px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

const NONE: Comment[] = [];

// What a project thread changed since it started. Read again whenever a turn ends or the terminal closes.
// Lines can be commented on, and the comments sent to the agent together.
export function DiffPanel(props: {
  threadId: string;
  title: string;
  // What the CLI of this conversation is called.
  who: string;
  working: boolean;
  terminal: boolean;
  onClose: () => void;
}) {
  const { threadId, working, terminal } = props;
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [bringing, setBringing] = useState(false);
  // Whether the diff was read since the work last could have changed.
  const [fresh, setFresh] = useState(false);
  const comments = useReview((state) => state.comments[threadId]) ?? NONE;
  const sending = useReview((state) => state.sending[threadId]) ?? false;
  const unsent = useReview((state) => state.failed[threadId]) ?? '';
  const review = useReview();
  const { drop } = review;
  const send = () =>
    review.send(threadId, (text) =>
      api('POST', `/api/threads/${threadId}/messages`, { text, attachments: [] }),
    );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDiff(await api<Diff>('GET', `/api/threads/${threadId}/diff`));
      setError('');
      setFresh(true);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }, [threadId]);
  useEffect(() => {
    setFresh(false);
    if (!working && !terminal) void load();
  }, [load, working, terminal]);

  const files = diff?.files ?? [];
  // Comments on lines that a later change took out of the diff. They are still sent.
  const shown = files.flatMap((file) =>
    file.hunks.flatMap((hunk) =>
      places(hunk).flatMap((place) => (place ? [{ ...place, path: file.path }] : [])),
    ),
  );
  const adrift = diff ? comments.filter((comment) => !shown.some((line) => sameLine(line, comment))) : [];
  const sum = (key: 'added' | 'removed') => files.reduce((total, file) => total + file[key], 0);
  return (
    <aside
      aria-label="Changes"
      className="flex w-full min-w-0 shrink-0 flex-col border-l border-border lg:w-1/2"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="font-semibold">Changes</h2>
        {diff && (
          <span className="flex items-center gap-2 truncate text-xs text-muted-foreground">
            {files.length === 1 ? '1 file' : `${files.length} files`}
            {files.length > 0 && <Counts added={sum('added')} removed={sum('removed')} />}
          </span>
        )}
        <span className="ml-auto" />
        {comments.length > 0 && (
          <button
            type="button"
            onClick={send}
            disabled={sending || terminal}
            title={
              terminal ? 'Close the terminal first.' : `Send your comments to ${props.who} as one message`
            }
            className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {comments.length === 1 ? 'Send 1 comment' : `Send ${comments.length} comments`}
          </button>
        )}
        <button
          type="button"
          onClick={() => setBringing(true)}
          disabled={bringing || working || terminal || files.length === 0}
          title={
            working
              ? `Wait until ${props.who} has finished.`
              : terminal
                ? 'Close the terminal first.'
                : files.length === 0
                  ? 'There are no changes to bring.'
                  : 'Add these changes to your repo as a new branch'
          }
          className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
        >
          <GitBranchPlus size={12} aria-hidden />
          Bring to my repo
        </button>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          title="Read the changes again"
          aria-label="Refresh"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {loading ? <LoaderCircle size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
        <button
          type="button"
          onClick={props.onClose}
          title="Close"
          aria-label="Close changes"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X size={16} />
        </button>
      </header>
      <div className="flex flex-1 flex-col gap-3 overflow-auto p-4">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {unsent && <p className="text-sm text-destructive">Your comments were not sent: {unsent}</p>}
        {!diff && !error && <p className="text-sm text-muted-foreground">Reading the changes…</p>}
        {diff && files.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nothing has changed since this conversation started.
          </p>
        )}
        {bringing && (
          <Bring
            threadId={threadId}
            title={props.title}
            ready={fresh && !working && !terminal && !loading}
            onClose={() => setBringing(false)}
          />
        )}
        {adrift.length > 0 && (
          <section aria-label="Comments on lines no longer shown" className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              These lines have changed since you commented. The comments are still sent.
            </p>
            {adrift.map((comment) => (
              <Saved key={comment.id} comment={comment} about onRemove={() => drop(threadId, comment.id)} />
            ))}
          </section>
        )}
        {files.map((file) => (
          <FileDiff
            key={file.path}
            file={file}
            threadId={threadId}
            comments={comments.filter((comment) => comment.path === file.path)}
          />
        ))}
        {diff?.truncated && (
          <p className="text-sm text-muted-foreground">There are more changes than are shown here.</p>
        )}
        {working && diff && (
          <p className="text-xs text-muted-foreground">
            {props.who} is working. This is read again when it finishes.
          </p>
        )}
        {terminal && !working && diff && (
          <p className="text-xs text-muted-foreground">
            The terminal is open. This is read again when you go back to chat.
          </p>
        )}
      </div>
    </aside>
  );
}
