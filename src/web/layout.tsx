import { Link, Outlet } from '@tanstack/react-router';
import { Fragment, useEffect } from 'react';
import { Toaster } from '@/components/ui/sonner.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import type { Thread } from '../shared/types.ts';
import { connect, useStore } from './client.ts';
import { ConfirmHost } from './confirm.tsx';
import { SECTIONS, type Section } from './sections.ts';
import { threadLink } from './thread.tsx';

export function Layout() {
  const all = useStore((s) => s.threads);
  const projects = useStore((s) => s.projects);
  const threads = all.filter((t) => !t.projectId);
  useEffect(connect, []);
  return (
    <TooltipProvider>
      <div className="flex h-screen">
        <nav className="flex w-56 shrink-0 flex-col gap-1 overflow-auto border-r border-border bg-muted/60 p-3 backdrop-blur-xl">
          <div className="mb-3 flex items-center gap-2 px-2">
            <BrandMark />
            <span className="text-lg font-semibold tracking-tight">frencrew</span>
          </div>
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
                    <ThreadLink key={thread.id} thread={thread} />
                  ))}
                </div>
              )}
              {path === '/projects' && projects.length > 0 && (
                <div className="mb-1 flex max-h-[40vh] flex-col gap-0.5 overflow-auto pl-6">
                  {projects.map((project) => (
                    <Fragment key={project.id}>
                      <Link
                        to="/projects/$projectId"
                        params={{ projectId: project.id }}
                        activeOptions={{ exact: true }}
                        title={project.path}
                        className={`${row} font-medium`}
                        activeProps={{ className: 'bg-background !text-foreground' }}
                      >
                        <span className="truncate">{project.name}</span>
                      </Link>
                      <div className="flex flex-col gap-0.5 pl-3">
                        {all
                          .filter((t) => t.projectId === project.id)
                          .map((thread) => (
                            <ThreadLink key={thread.id} thread={thread} />
                          ))}
                      </div>
                    </Fragment>
                  ))}
                </div>
              )}
            </Fragment>
          ))}
        </nav>
        <main className="flex-1 overflow-auto">
          <Outlet />
        </main>
        <ConfirmHost />
        <Toaster />
      </div>
    </TooltipProvider>
  );
}

const row =
  'flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-background hover:text-foreground';

function ThreadLink({ thread }: { thread: Thread }) {
  return (
    <Link
      {...threadLink(thread)}
      title={thread.title}
      className={row}
      activeProps={{ className: 'bg-background !text-foreground' }}
    >
      <span className={`truncate ${thread.unread ? 'font-semibold text-foreground' : ''}`}>
        {thread.title}
      </span>
      <StatusDot thread={thread} />
    </Link>
  );
}

// Working pulses, Failed and Needs you keep their colour, and a plain dot means unread.
function StatusDot({ thread }: { thread: Thread }) {
  const [label, color] =
    thread.status === 'working'
      ? ['Working', 'animate-pulse bg-primary']
      : thread.status === 'failed'
        ? ['Failed', 'bg-red-500']
        : thread.status === 'needs_you'
          ? ['Needs you', 'bg-amber-500']
          : thread.unread
            ? ['Unread', 'bg-primary']
            : ['', ''];
  if (!label) return null;
  const name = thread.unread && label !== 'Unread' ? `${label}, unread` : label;
  return (
    <span role="img" aria-label={name} title={name} className={`size-1.5 shrink-0 rounded-full ${color}`} />
  );
}

// The app's mark: three agents working as one crew.
function BrandMark() {
  return (
    <span className="bg-brand-gradient flex size-7 shrink-0 items-center justify-center rounded-lg shadow-sm">
      <svg viewBox="0 0 24 24" className="size-4.5" aria-hidden>
        <title>frencrew</title>
        <path
          d="M12 6.500 6.500 16.500h11z"
          fill="none"
          stroke="white"
          strokeOpacity="0.55"
          strokeWidth="1.500"
        />
        <circle cx="12" cy="6.500" r="3" fill="white" />
        <circle cx="6.500" cy="16.500" r="3" fill="white" />
        <circle cx="17.500" cy="16.500" r="3" fill="white" />
      </svg>
    </span>
  );
}

export function EmptyState({ section }: { section: Section }) {
  const Icon = section.icon;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="relative mb-2 flex size-16 items-center justify-center rounded-2xl border bg-card/70 shadow-sm">
        <span
          className="bg-brand-gradient absolute inset-0 -z-10 rounded-2xl opacity-40 blur-xl"
          aria-hidden
        />
        <Icon size={28} className="text-primary" aria-hidden />
      </span>
      <h1 className="text-lg font-semibold">{section.empty?.title}</h1>
      <p className="text-sm text-muted-foreground">{section.empty?.text}</p>
    </div>
  );
}
