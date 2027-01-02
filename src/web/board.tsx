import { Link } from '@tanstack/react-router';
import { Kanban } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx';
import type { Thread } from '../shared/types.ts';
import { useStore } from './client.ts';
import { boardColumns } from './columns.ts';
import { ThreadCard } from './home.tsx';
import { Empty } from './layout.tsx';
import { listed } from './sidebar.tsx';
import { primary } from './signin.tsx';

// Every conversation, in a column per status. Nothing is dragged: the status is the agent's doing.
export function BoardPage() {
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.loaded);
  const projects = useStore((s) => s.projects);
  const [filter, setFilter] = useState('all');
  const [all, setAll] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const where = (thread: Thread) => projects.find((p) => p.id === thread.projectId)?.name ?? 'Assistant';

  // As in the sidebar: a finished automation run is in the Inbox, and an archived conversation nowhere.
  const shown = listed(threads);
  if (loaded && shown.length === 0) {
    return (
      <div className="flex h-full flex-col justify-center">
        <Empty icon={Kanban} title="Nothing here yet" text="Your conversations will be here, by status.">
          <Link to="/" className={primary}>
            Start a conversation
          </Link>
        </Empty>
      </div>
    );
  }
  return (
    <div className="p-8 max-sm:p-4">
      <div className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Board</h1>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger size="sm" aria-label="Filter" className="max-w-56 cursor-pointer">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All conversations</SelectItem>
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}
                {/* Two projects of one name are told apart by where they are. */}
                {projects.some((p) => p.id !== project.id && p.name === project.name) && (
                  <span className="text-muted-foreground">{project.remote ?? project.path}</span>
                )}
              </SelectItem>
            ))}
            <SelectItem value="assistant">Assistant</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex gap-4 overflow-x-auto max-sm:flex-col">
        {boardColumns(shown, filter).map((column) => {
          const short = column.status === 'done' && !all;
          return (
            <section
              key={column.status}
              className="flex min-w-60 flex-1 flex-col gap-2 rounded-xl bg-muted/50 p-3 max-sm:min-w-0"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium">
                  {column.label}{' '}
                  <span className="font-normal text-muted-foreground">{column.threads.length}</span>
                </h2>
                {column.status === 'done' && column.threads.length > 10 && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline"
                    onClick={() => setAll(!all)}
                  >
                    {all ? 'Show fewer' : `Show all ${column.threads.length}`}
                  </button>
                )}
              </div>
              {loaded && column.threads.length === 0 && (
                <p className="text-sm text-muted-foreground">No conversations.</p>
              )}
              {column.threads.length > 0 && (
                <ul className="flex flex-col gap-2">
                  {(short ? column.threads.slice(0, 10) : column.threads).map((thread) => (
                    <li key={thread.id}>
                      <ThreadCard
                        thread={thread}
                        where={where(thread)}
                        now={now}
                        urgent={column.status === 'needs_you'}
                      />
                      {thread.waiting && (
                        <p className="mt-1 px-1 text-xs text-muted-foreground">
                          Queued. Waiting for a free sandbox.
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
