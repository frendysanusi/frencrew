import { Link, Outlet } from '@tanstack/react-router';
import { Fragment, useEffect } from 'react';
import type { Thread } from '../shared/types.ts';
import { connect, useStore } from './client.ts';
import { SECTIONS, type Section } from './sections.ts';

export function Layout() {
  const threads = useStore((s) => s.threads);
  useEffect(connect, []);
  return (
    <div className="flex h-screen">
      <nav className="flex w-56 shrink-0 flex-col gap-1 overflow-auto border-r border-border bg-muted p-3">
        <div className="mb-3 px-2 text-lg font-semibold">frencrew</div>
        {SECTIONS.map(({ path, label, icon: Icon }) => (
          <Fragment key={path}>
            <Link
              to={path}
              activeOptions={{ exact: true }}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
              activeProps={{ className: 'bg-background !text-foreground font-medium' }}
            >
              <Icon size={16} aria-hidden />
              {label}
            </Link>
            {path === '/assistant' && threads.length > 0 && (
              <div className="mb-1 flex max-h-[40vh] flex-col gap-0.5 overflow-auto pl-6">
                {threads.map((thread) => (
                  <Link
                    key={thread.id}
                    to="/assistant/$threadId"
                    params={{ threadId: thread.id }}
                    title={thread.title}
                    className="flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
                    activeProps={{ className: 'bg-background !text-foreground' }}
                  >
                    <span className={`truncate ${thread.unread ? 'font-semibold text-foreground' : ''}`}>
                      {thread.title}
                    </span>
                    <StatusDot thread={thread} />
                  </Link>
                ))}
              </div>
            )}
          </Fragment>
        ))}
      </nav>
      <main className="flex-1 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}

// Working pulses, Failed and Needs you keep their colour, and a plain dot means unread.
function StatusDot({ thread }: { thread: Thread }) {
  const [label, color] =
    thread.status === 'working'
      ? ['Working', 'animate-pulse bg-accent']
      : thread.status === 'failed'
        ? ['Failed', 'bg-red-500']
        : thread.status === 'needs_you'
          ? ['Needs you', 'bg-amber-500']
          : thread.unread
            ? ['Unread', 'bg-accent']
            : ['', ''];
  if (!label) return null;
  const name = thread.unread && label !== 'Unread' ? `${label}, unread` : label;
  return (
    <span role="img" aria-label={name} title={name} className={`size-1.5 shrink-0 rounded-full ${color}`} />
  );
}

export function EmptyState({ section }: { section: Section }) {
  const Icon = section.icon;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <Icon size={32} className="text-muted-foreground" aria-hidden />
      <h1 className="text-lg font-semibold">{section.empty?.title}</h1>
      <p className="text-sm text-muted-foreground">{section.empty?.text}</p>
    </div>
  );
}
