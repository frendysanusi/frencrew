import { Link } from '@tanstack/react-router';
import { ArrowRight, Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Thread } from '../shared/types.ts';
import { openRequests, useStore } from './client.ts';
import { ago, BrandMark, listed } from './sidebar.tsx';
import { useSignInStatus } from './signin.tsx';
import { NewThread, threadLink } from './thread.tsx';
import { Timeline } from './timeline.tsx';

const greeting = (hour: number) =>
  hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
const STATUS = { working: 'Working', needs_you: 'Needs you', done: 'Done', failed: 'Failed' };
// What comes before a card's last line, so it reads as what the conversation does.
const DOES = { working: 'Working on: ', needs_you: 'Asks: ', done: '', failed: '' };

// Where frencrew opens: a place to start a conversation, and what is waiting.
export function HomePage() {
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.loaded);
  const projects = useStore((s) => s.projects);
  const status = useSignInStatus();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const waiting = listed(threads).filter((t) => t.status === 'needs_you');
  // The narrow sidebar has no list, so every conversation can be reached from here.
  const [all, setAll] = useState(false);
  const others = listed(threads).filter((t) => t.status !== 'needs_you');
  const recent = all ? others : others.slice(0, 4);
  const where = (thread: Thread) => projects.find((p) => p.id === thread.projectId)?.name ?? 'Assistant';
  const signedIn = !!status && (status.claude || status.codex);
  // Shown until the first conversation exists.
  const steps = [
    { done: signedIn, text: 'Sign in to Claude or Codex', to: '/settings' },
    {
      done: projects.length > 0,
      text: 'Add a git repo as a project, if you want it to code',
      to: '/projects',
    },
    { done: false, text: 'Start a conversation below', to: undefined },
  ] as const;

  return (
    <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-8 px-8 pt-[10vh] pb-12 max-sm:gap-6 max-sm:px-4 max-sm:pt-6">
      <header className="flex flex-col gap-4">
        <BrandMark className="size-12 rounded-2xl" />
        <h1 className="text-3xl font-semibold tracking-tight text-balance max-sm:text-2xl">
          {greeting(new Date(now).getHours())}.{' '}
          <span className="text-brand-gradient">What should the crew work on?</span>
        </h1>
      </header>
      <NewThread home />
      {loaded && threads.length === 0 && (
        <section className="rounded-xl border bg-card/80 p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-medium">Getting started</h2>
          <ol className="flex flex-col gap-2 text-sm">
            {steps.map((step, index) => (
              <li key={step.text} className="flex items-center gap-3">
                <span
                  className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium ${step.done ? 'bg-green-500/15 text-green-700 dark:text-green-400' : 'bg-secondary text-muted-foreground'}`}
                >
                  {step.done ? <Check size={14} aria-label="Done" /> : index + 1}
                </span>
                {step.to && !step.done ? (
                  <Link to={step.to} className="text-primary underline-offset-4 hover:underline">
                    {step.text}
                  </Link>
                ) : (
                  <span className={step.done ? 'text-muted-foreground line-through' : ''}>{step.text}</span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {waiting.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-medium">Waiting for you</h2>
          <ul className="flex flex-col gap-2">
            {waiting.map((thread) => (
              <li key={thread.id} className="flex flex-col gap-2">
                <ThreadCard thread={thread} where={where(thread)} now={now} urgent />
                <Asked thread={thread} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {recent.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-medium">{all ? 'All conversations' : 'Recent'}</h2>
            {others.length > 4 && (
              <button
                type="button"
                className="cursor-pointer text-xs text-primary underline-offset-4 hover:underline"
                onClick={() => setAll(!all)}
              >
                {all ? 'Show fewer' : `Show all ${others.length}`}
              </button>
            )}
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {recent.map((thread) => (
              <li key={thread.id}>
                <ThreadCard thread={thread} where={where(thread)} now={now} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// What a waiting conversation asks, answered without opening it. Only its page marks it read.
function Asked({ thread }: { thread: Thread }) {
  const items = useStore((s) => s.timelines[thread.id]);
  const loadThread = useStore((s) => s.loadThread);
  // A timeline is kept up to date only once it has been read. A read that failed is tried again
  // when the conversation next changes.
  const unknown = items === undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: also runs when the conversation changes
  useEffect(() => {
    if (unknown) void loadThread(thread.id);
  }, [thread.id, thread.updatedAt, unknown, loadThread]);
  if (!openRequests(items ?? []).length) return null;
  return (
    <fieldset aria-label={`Asked in ${thread.title}`} className="ml-4 flex min-w-0 flex-col gap-2">
      <Timeline items={items ?? []} threadId={thread.id} waiting />
    </fieldset>
  );
}

export function ThreadCard(props: { thread: Thread; where: string; now: number; urgent?: boolean }) {
  const { thread } = props;
  return (
    <Link
      {...threadLink(thread)}
      className={`group flex items-center gap-3 rounded-xl border bg-card/80 px-4 py-3 shadow-sm transition-colors hover:border-primary/50 ${props.urgent ? 'border-amber-500/60' : ''}`}
    >
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm ${thread.unread ? 'font-semibold' : 'font-medium'}`}>
          {thread.title}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {props.where} · {STATUS[thread.status]} · {ago(thread.updatedAt, props.now)}
        </span>
        {thread.activity && (
          <span
            className={`mt-0.5 block truncate text-xs ${thread.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {DOES[thread.status]}
            {thread.activity}
          </span>
        )}
      </span>
      <ArrowRight
        size={16}
        className="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
        aria-hidden
      />
    </Link>
  );
}
