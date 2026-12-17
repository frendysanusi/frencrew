import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { type LucideIcon, Menu, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet.tsx';
import { Toaster } from '@/components/ui/sonner.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { connect } from './client.ts';
import { ConfirmHost } from './confirm.tsx';
import type { Section } from './sections.ts';
import { BrandMark, Sidebar } from './sidebar.tsx';
import { primary } from './signin.tsx';

export function Layout() {
  useEffect(connect, []);
  const [drawer, setDrawer] = useState(false);
  // Going anywhere closes the phone's drawer.
  const { pathname } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page changes
  useEffect(() => setDrawer(false), [pathname]);
  return (
    <TooltipProvider>
      <div className="flex h-dvh max-sm:flex-col">
        <Sidebar />
        {/* On a phone the sidebar is a drawer, opened from a bar across the top. */}
        <header className="flex shrink-0 items-center gap-2 border-b bg-muted/60 px-2 py-1.5 backdrop-blur-xl sm:hidden">
          <Sheet open={drawer} onOpenChange={setDrawer}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open menu">
                <Menu />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              className="w-[min(20rem,85vw)] gap-0 bg-muted p-0"
              aria-describedby={undefined}
            >
              <SheetTitle className="sr-only">Menu</SheetTitle>
              <Sidebar full />
            </SheetContent>
          </Sheet>
          <Link to="/" className="flex min-w-0 flex-1 items-center gap-2">
            <BrandMark className="size-6" />
            <span className="font-semibold tracking-tight">frencrew</span>
          </Link>
          <Button asChild variant="ghost" size="icon" aria-label="New conversation">
            <Link to="/">
              <Plus />
            </Link>
          </Button>
        </header>
        <main className="min-h-0 min-w-0 flex-1 overflow-auto">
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
    <div className="flex flex-col items-center justify-center gap-2 p-8 text-center max-sm:p-4">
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
