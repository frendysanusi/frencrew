import { Link, Outlet } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { Toaster } from '@/components/ui/sonner.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { connect } from './client.ts';
import { ConfirmHost } from './confirm.tsx';
import type { Section } from './sections.ts';
import { Sidebar } from './sidebar.tsx';
import { primary } from './signin.tsx';

export function Layout() {
  useEffect(connect, []);
  return (
    <TooltipProvider>
      <div className="flex h-screen">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-auto">
          <Outlet />
        </main>
        <ConfirmHost />
        <Toaster />
      </div>
    </TooltipProvider>
  );
}

// What a page shows when it has nothing yet: what would be here, and the way to get some.
export function Empty(props: { icon: LucideIcon; title: string; text: string; children?: ReactNode }) {
  const Icon = props.icon;
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="relative mb-2 flex size-16 items-center justify-center rounded-2xl border bg-card/70 shadow-sm">
        <span
          className="bg-brand-gradient absolute inset-0 -z-10 rounded-2xl opacity-40 blur-xl"
          aria-hidden
        />
        <Icon size={28} className="text-primary" aria-hidden />
      </span>
      <h2 className="text-lg font-semibold">{props.title}</h2>
      <p className="max-w-sm text-sm text-muted-foreground">{props.text}</p>
      {props.children && <div className="mt-3">{props.children}</div>}
    </div>
  );
}

export function EmptyState({ section }: { section: Section }) {
  return (
    <div className="flex h-full flex-col justify-center">
      <Empty icon={section.icon} title={section.empty?.title ?? ''} text={section.empty?.text ?? ''}>
        {section.path === '/inbox' && (
          <Link to="/automations" className={primary}>
            Set up an automation
          </Link>
        )}
      </Empty>
    </div>
  );
}
