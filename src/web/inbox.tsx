import { Link } from '@tanstack/react-router';
import { Archive, ArchiveRestore, Inbox } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button.tsx';
import type { Thread } from '../shared/types.ts';
import { api, useStore } from './client.ts';
import { Empty } from './layout.tsx';
import { ago } from './sidebar.tsx';
import { primary } from './signin.tsx';
import { threadLink } from './thread.tsx';

// What a run shows before it has a result of its own.
const STATE = {
  working: 'Working…',
  needs_you: 'Waiting for your answer.',
  failed: 'The run failed.',
  done: 'No result.',
};

// The runs of the automations that still exist, newest first. Those that found nothing are
// archived by themselves, and the rest stay until the user archives them.
export function InboxPage() {
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.loaded);
  const projects = useStore((s) => s.projects);
  const [archived, setArchived] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // An archived run stays here when its automation is deleted: it is listed nowhere else.
  const runs = threads.filter((t) => t.automationId || t.archived);
  const away = runs.filter((t) => t.archived);
  const shown = archived ? away : runs.filter((t) => !t.archived);
  const set = (thread: Thread) =>
    api('POST', `/api/threads/${thread.id}/archive`, { archived: !thread.archived }).catch((e) =>
      toast.error((e as Error).message),
    );

  if (loaded && runs.length === 0) {
    return (
      <div className="flex h-full flex-col justify-center">
        <Empty icon={Inbox} title="Nothing here yet" text="What your automations find will show up here.">
          <Link to="/automations" className={primary}>
            Set up an automation
          </Link>
        </Empty>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-3xl p-8 max-sm:p-4">
      <div className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{archived ? 'Archived' : 'Inbox'}</h1>
        {(away.length > 0 || archived) && (
          <Button variant="ghost" size="sm" className="cursor-pointer" onClick={() => setArchived(!archived)}>
            {archived ? 'Back to Inbox' : `Archived (${away.length})`}
          </Button>
        )}
      </div>
      {loaded && shown.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {archived ? 'Nothing is archived.' : 'All caught up. Runs that found nothing are under Archived.'}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {shown.map((thread) => {
          const where = projects.find((p) => p.id === thread.projectId)?.name ?? 'Assistant';
          const result = thread.status === 'done' && thread.report ? thread.report : STATE[thread.status];
          return (
            <li
              key={thread.id}
              className={`group flex items-start gap-2 rounded-xl border bg-card/80 py-3 pr-2 pl-4 shadow-sm transition-colors hover:border-primary/50 ${thread.status === 'needs_you' ? 'border-amber-500/60' : ''}`}
            >
              <Link {...threadLink(thread)} className="flex min-w-0 flex-1 items-start gap-3">
                <span
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${thread.unread ? 'bg-primary' : 'bg-transparent'}`}
                  aria-hidden
                />
                {thread.unread && <span className="sr-only">Unread:</span>}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className={`truncate text-sm ${thread.unread ? 'font-semibold' : 'font-medium'}`}>
                      {thread.title}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {where} · {ago(thread.updatedAt, now)}
                    </span>
                  </span>
                  <span
                    className={`mt-0.5 line-clamp-2 text-sm ${thread.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                  >
                    {result}
                  </span>
                </span>
              </Link>
              {(thread.archived || thread.status === 'done' || thread.status === 'failed') && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0 cursor-pointer text-muted-foreground"
                  title={thread.archived ? 'Move back to Inbox' : 'Archive'}
                  aria-label={`${thread.archived ? 'Move back to Inbox' : 'Archive'}: ${thread.title}`}
                  onClick={() => set(thread)}
                >
                  {thread.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
