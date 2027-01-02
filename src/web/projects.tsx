import { Link, useParams } from '@tanstack/react-router';
import { FolderGit2, FolderOpen, LoaderCircle, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { api, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { FolderPicker } from './folders.tsx';
import { ThreadCard } from './home.tsx';
import { Empty } from './layout.tsx';
import { listed } from './sidebar.tsx';
import { primary } from './signin.tsx';
import { NewThread } from './thread.tsx';

export function ProjectsPage() {
  const projects = useStore((s) => s.projects);
  const threads = useStore((s) => s.threads);
  const loadProjects = useStore((s) => s.loadProjects);
  const [picking, setPicking] = useState(false);
  const [repo, setRepo] = useState('');
  const [cloning, setCloning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      await loadProjects();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const add = async (path: string) => {
    await api('POST', '/api/projects', { path });
    await loadProjects();
  };

  const clone = (event: FormEvent) => {
    event.preventDefault();
    setCloning(true);
    void run(async () => {
      await api('POST', '/api/projects', { repo: repo.trim() });
      setRepo('');
    }).finally(() => setCloning(false));
  };

  return (
    <div className="mx-auto max-w-2xl p-8 max-sm:p-4">
      <h1 className="mb-1 text-2xl font-semibold tracking-tight">Projects</h1>
      <p className="mb-4 text-sm text-muted-foreground">
        A git repo on this computer, a folder that holds several, or a repo on GitHub. Work happens on a copy,
        and your folder is never changed.
      </p>
      <button
        type="button"
        disabled={busy}
        className={`${primary} mb-2 gap-1.5`}
        onClick={() => setPicking(true)}
      >
        <FolderOpen size={16} aria-hidden />
        Add project
      </button>
      <FolderPicker
        open={picking}
        onOpenChange={setPicking}
        title="Add a project"
        text="Open the folder of a git repo on this computer. You can also paste its path."
        action={(name) => `Add ${name}`}
        onPick={add}
      />
      <form onSubmit={clone} className="mb-2 flex gap-2">
        <input
          aria-label="GitHub repo"
          placeholder="owner/repo, or a git address"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-lg border border-input bg-card/80 px-3 py-2 font-mono text-sm"
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
        />
        <button type="submit" disabled={busy || !repo.trim()} className={`${primary} gap-1.5`}>
          {cloning && <LoaderCircle size={14} className="animate-spin" aria-hidden />}
          {cloning ? 'Cloning…' : 'Add from GitHub'}
        </button>
      </form>
      <p className="mb-2 text-xs text-muted-foreground">
        A GitHub repo is cloned with git's own sign-in on this computer. Your login never enters a sandbox.
      </p>
      {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
      {projects.length === 0 ? (
        <Empty
          icon={FolderGit2}
          title="No projects yet"
          text="Add a git repo by its folder. Conversations in it work on a copy, and your folder is never changed."
        />
      ) : (
        <ul className="mt-4 divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs">
          {projects.map((project) => {
            const count = threads.filter((t) => t.projectId === project.id).length;
            return (
              <li key={project.id} className="flex items-center gap-3 px-4 py-3">
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: project.id }}
                  className="min-w-0 flex-1 hover:underline"
                >
                  <div className="truncate text-sm font-medium">{project.name}</div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {project.remote ?? project.path}
                  </div>
                </Link>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {count === 1 ? '1 conversation' : `${count} conversations`}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    const sure = await confirmAction({
                      title: `Remove ${project.name}?`,
                      text: project.remote
                        ? "It is removed from frencrew, with frencrew's copy of it. The repo itself stays as it is."
                        : 'It is removed from frencrew. The folder stays as it is.',
                      action: 'Remove',
                      destructive: true,
                    });
                    if (sure) void run(() => api('DELETE', `/api/projects/${project.id}`));
                  }}
                  title="Remove project"
                  aria-label={`Remove ${project.name}`}
                  className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Trash2 size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ProjectPage() {
  const { projectId } = useParams({ strict: false }) as { projectId: string };
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const threads = useStore((s) => s.threads);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!project) return <p className="p-8 text-sm text-muted-foreground">This project is not in frencrew.</p>;
  const mine = listed(threads).filter((t) => t.projectId === project.id);
  return (
    <NewThread key={project.id} project={project}>
      {mine.length > 0 && (
        <section className="mt-4">
          <h2 className="text-sm font-medium">Conversations in this project</h2>
          <p className="mb-2 text-xs text-muted-foreground">
            They can read each other's transcripts, so one can build on what another found. Runs of an
            automation are left out.
          </p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {mine.map((thread) => (
              <li key={thread.id}>
                <ThreadCard thread={thread} where={thread.branch ?? project.name} now={now} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </NewThread>
  );
}
