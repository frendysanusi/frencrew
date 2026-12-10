import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Diff, DiffFile } from '../shared/types.ts';
import { api } from './client.ts';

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

function FileDiff({ file }: { file: DiffFile }) {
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
        <div className="overflow-x-auto border-t border-border font-mono text-xs leading-5">
          {/* As wide as the longest line, so a tint reaches the end of every line when scrolled. */}
          <div className="w-max min-w-full">
            {file.hunks.map((hunk) => (
              <div key={hunk.header}>
                <div className="bg-muted px-3 text-muted-foreground">{hunk.header}</div>
                {hunk.lines.map((line, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: lines of a hunk never reorder
                  <div key={index} className={`whitespace-pre px-3 ${tint(line)}`}>
                    {line || ' '}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </details>
  );
}

// What a project thread changed since it started. Read again whenever a turn ends or the terminal closes.
export function DiffPanel(props: {
  threadId: string;
  working: boolean;
  terminal: boolean;
  onClose: () => void;
}) {
  const { threadId, working, terminal } = props;
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDiff(await api<Diff>('GET', `/api/threads/${threadId}/diff`));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }, [threadId]);
  useEffect(() => {
    if (!working && !terminal) void load();
  }, [load, working, terminal]);

  const files = diff?.files ?? [];
  const sum = (key: 'added' | 'removed') => files.reduce((total, file) => total + file[key], 0);
  return (
    <aside
      aria-label="Changes"
      className="flex w-full min-w-0 shrink-0 flex-col border-l border-border lg:w-1/2"
    >
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="font-semibold">Changes</h2>
        {diff && (
          <span className="flex items-center gap-2 truncate text-xs text-muted-foreground">
            {files.length === 1 ? '1 file' : `${files.length} files`}
            {files.length > 0 && <Counts added={sum('added')} removed={sum('removed')} />}
          </span>
        )}
        <button
          type="button"
          onClick={load}
          disabled={loading}
          title="Read the changes again"
          aria-label="Refresh"
          className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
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
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!diff && !error && <p className="text-sm text-muted-foreground">Reading the changes…</p>}
        {diff && files.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nothing has changed since this conversation started.
          </p>
        )}
        {files.map((file) => (
          <FileDiff key={file.path} file={file} />
        ))}
        {diff?.truncated && (
          <p className="text-sm text-muted-foreground">There are more changes than are shown here.</p>
        )}
        {working && diff && (
          <p className="text-xs text-muted-foreground">
            Claude is working. This is read again when it finishes.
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
