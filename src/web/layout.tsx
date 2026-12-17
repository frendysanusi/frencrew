import { Outlet } from '@tanstack/react-router';
import { useEffect } from 'react';
import { Toaster } from '@/components/ui/sonner.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { connect } from './client.ts';
import { ConfirmHost } from './confirm.tsx';
import type { Section } from './sections.ts';
import { Sidebar } from './sidebar.tsx';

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
