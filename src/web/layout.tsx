import { Link, Outlet } from '@tanstack/react-router';
import { SECTIONS, type Section } from './sections.ts';

export function Layout() {
  return (
    <div className="flex h-screen">
      <nav className="flex w-56 shrink-0 flex-col gap-1 border-r border-border bg-muted p-3">
        <div className="mb-3 px-2 text-lg font-semibold">frencrew</div>
        {SECTIONS.map(({ path, label, icon: Icon }) => (
          <Link
            key={path}
            to={path}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
            activeProps={{ className: 'bg-background !text-foreground font-medium' }}
          >
            <Icon size={16} aria-hidden />
            {label}
          </Link>
        ))}
      </nav>
      <main className="flex-1 overflow-auto">
        <Outlet />
      </main>
    </div>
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
