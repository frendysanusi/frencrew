import { Link, useParams } from '@tanstack/react-router';
import { Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { NewThread } from './thread.tsx';

export function ProjectsPage() {
  const projects = useStore((s) => s.projects);
  const threads = useStore((s) => s.threads);
  const loadProjects = useStore((s) => s.loadProjects);
  const [path, setPath] = useState('');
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
  const add = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api('POST', '/api/projects', { path: path.trim() });
      setPath('');
    });
  };

  return (
    <div className="mx-auto max-w-2xl p-8">
      <h1 className="mb-1 text-lg font-semibold">Projects</h1>
      <p className="mb-4 text-sm text-muted-foreground">
        A project is a git repo on this computer. Claude works on a copy of it inside a sandbox, and the
        folder itself is never changed.
      </p>
      <form onSubmit={add} className="mb-2 flex gap-2">
        <input
          aria-label="Folder of the git repo"
          placeholder="/home/you/code/my-repo"
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 font-mono text-sm"
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <button
          type="submit"
          disabled={busy || !path.trim()}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          Add project
        </button>
      </form>
      {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
      {projects.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">No projects yet. Add one by its folder.</p>
      ) : (
        <ul className="mt-4 divide-y divide-border rounded-md border border-border">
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
                  <div className="truncate font-mono text-xs text-muted-foreground">{project.path}</div>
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
                      text: 'It is removed from frencrew. The folder stays as it is.',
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
  if (!project) return <p className="p-8 text-sm text-muted-foreground">This project is not in frencrew.</p>;
  return <NewThread key={project.id} project={project} />;
}
