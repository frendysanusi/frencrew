import { Link, useNavigate } from '@tanstack/react-router';
import { Archive, ArchiveRestore, Inbox } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { GitHubItem, GitHubWaiting, Thread } from '../shared/types.ts';
import { api, draftFor, useStore } from './client.ts';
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

// Pull requests or issues that wait for the user on GitHub. Their text is a stranger's, and is
// shown as plain text.
// `total`: how many GitHub has, and `all`: where it lists them.
function Waiting(props: { title: string; items: GitHubItem[]; now: number; total: number; all: string }) {
  const navigate = useNavigate();
  if (props.items.length === 0) return null;
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-medium">{props.title}</h2>
      <ul className="flex flex-col gap-2">
        {props.items.map(({ projectId, ...item }) => (
          <li
            key={item.url}
            className="flex items-center gap-3 rounded-xl border bg-card/80 py-3 pr-3 pl-4 shadow-sm max-sm:flex-col max-sm:items-start"
          >
            <div className="min-w-0 flex-1 max-sm:w-full">
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="block truncate text-sm font-medium hover:underline"
              >
                {item.title}
              </a>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                <span className="truncate">
                  {item.repo}#{item.number} · {item.author} · {ago(item.updatedAt, props.now)}
                </span>
                {item.pull?.draft && <Badge variant="outline">Draft</Badge>}
              </div>
            </div>
            {projectId ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 cursor-pointer"
                aria-label={`Start a conversation: ${item.title}`}
                onClick={() => {
                  useStore.setState({ draft: draftFor({ ...item, projectId }) });
                  void navigate({ to: '/projects/$projectId', params: { projectId } });
                }}
              >
                Start a conversation
              </Button>
            ) : (
              <span className="shrink-0 text-xs text-muted-foreground">
                Its repo is not a project yet.{' '}
                <Link to="/projects" className="underline">
                  Add it
                </Link>
              </span>
            )}
          </li>
        ))}
      </ul>
      {props.total > props.items.length && (
        <p className="mt-2 text-xs text-muted-foreground">
          The {props.items.length} last changed of {props.total}.{' '}
          <a href={props.all} target="_blank" rel="noreferrer" className="underline">
            See all on GitHub
          </a>
        </p>
      )}
    </section>
  );
}

// What waits for the user on GitHub, and below it the runs of the automations that still exist,
// newest first. Runs that found nothing are archived by themselves, and the rest stay until the
// user archives them.
export function InboxPage() {
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.loaded);
  const projects = useStore((s) => s.projects);
  const github = useStore((s) => s.github);
  const [githubError, setGithubError] = useState('');
  const [archived, setArchived] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // Once each time the page opens. The server asks GitHub at most every two minutes.
  useEffect(() => {
    api<GitHubWaiting>('GET', '/api/plugins/github/waiting').then(
      (found) => useStore.setState({ github: found }),
      (e: Error) => {
        // What was read before may be of a sign-in that is gone.
        useStore.setState({ github: null });
        setGithubError(e.message);
      },
    );
  }, []);
  const waiting = (github?.pulls.length ?? 0) + (github?.issues.length ?? 0);
  const note = githubError ? (
    <p className="mt-6 text-xs text-destructive">{githubError}</p>
  ) : (
    github?.connected === false && (
      <p className="mt-6 text-xs text-muted-foreground">
        Connect GitHub in{' '}
        <Link to="/settings" className="underline">
          Settings
        </Link>{' '}
        to see pull requests to review and issues assigned to you here.
      </p>
    )
  );

  // An archived run stays here when its automation is deleted: it is listed nowhere else.
  const runs = threads.filter((t) => t.automationId || t.archived);
  const away = runs.filter((t) => t.archived);
  const shown = archived ? away : runs.filter((t) => !t.archived);
  const set = (thread: Thread) =>
    api('POST', `/api/threads/${thread.id}/archive`, { archived: !thread.archived }).catch((e) =>
      toast.error((e as Error).message),
    );

  if (loaded && runs.length === 0 && waiting === 0) {
    return (
      <div className="flex h-full flex-col justify-center">
        <Empty icon={Inbox} title="Nothing here yet" text="What your automations find will show up here.">
          <Link to="/automations" className={primary}>
            Set up an automation
          </Link>
          <div className="mx-auto max-w-sm">{note}</div>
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
      {!archived && github && (
        <>
          <Waiting
            title="Pull requests to review"
            items={github.pulls}
            now={now}
            total={github.totals.pulls}
            all="https://github.com/pulls/review-requested"
          />
          <Waiting
            title="Issues assigned to you"
            items={github.issues}
            now={now}
            total={github.totals.issues}
            all="https://github.com/issues/assigned"
          />
        </>
      )}
      {!archived && waiting > 0 && shown.length > 0 && (
        <h2 className="mb-2 text-sm font-medium">From your automations</h2>
      )}
      {/* Without a run of any kind there is nothing to be caught up with. */}
      {loaded && shown.length === 0 && (archived || runs.length > 0) && (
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
      {!archived && note}
    </div>
  );
}
