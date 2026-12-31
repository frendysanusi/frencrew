import { ExternalLink, Folder, FolderOpen, GitBranch, Plus, RefreshCw, Terminal, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { Skill, SkillFolder, SkillScope } from '../shared/types.ts';
import { api, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { FolderPicker } from './folders.tsx';

const field = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';
// What the one box takes, each with an example. `fits`: what was typed is of this kind.
const FROM = [
  {
    icon: Folder,
    label: 'Local folder',
    example: '/home/you/skills',
    fits: (text: string) => text.startsWith('/'),
  },
  {
    icon: GitBranch,
    label: 'GitHub repo',
    example: 'owner/repo or https://github.com/owner/repo',
    fits: (text: string) => !/\s/.test(text) && !text.startsWith('/') && text.includes('/'),
  },
  {
    icon: Terminal,
    label: 'skills.sh line',
    example: 'npx skills add owner/repo --skill name',
    fits: (text: string) => /(^|\s)skills(@\S+)?\s+(add|a)(\s|$)/.test(text),
  },
];

const WHERE: Record<SkillScope, string> = { all: 'Everywhere', projects: 'Chosen projects', off: 'Off' };

// One skill and where it applies. Picking projects saves on every tick.
// `busy`: a change is being saved, and the next one must start from its result.
function SkillRow(props: {
  skill: Skill;
  busy: boolean;
  save: (scope: SkillScope, projectIds: string[]) => void;
}) {
  const { skill, busy, save } = props;
  const projects = useStore((state) => state.projects);
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-sm">{skill.name}</div>
          <div className="line-clamp-2 text-sm text-muted-foreground" title={skill.description}>
            {skill.description || 'No description.'}
          </div>
        </div>
        {skill.hiddenBy ? (
          <span className="max-w-[50%] break-all text-right text-xs text-muted-foreground">
            Not used: {skill.hiddenBy === 'frencrew' ? 'frencrew has' : `${skill.hiddenBy} has`} a skill of
            this name
          </span>
        ) : (
          <select
            value={skill.scope}
            disabled={busy}
            onChange={(event) => save(event.target.value as SkillScope, skill.projectIds)}
            aria-label={`Where ${skill.name} applies`}
            className={`${field} shrink-0`}
          >
            {Object.entries(WHERE).map(([scope, label]) => (
              <option key={scope} value={scope}>
                {label}
              </option>
            ))}
          </select>
        )}
      </div>
      {skill.error && <p className="break-all text-sm text-destructive">{skill.error}</p>}
      {!skill.hiddenBy && skill.scope === 'projects' && (
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <legend className="sr-only">Projects {skill.name} applies to</legend>
          {projects.length === 0 && (
            <span className="text-muted-foreground">Add a project first, under Projects.</span>
          )}
          {projects.map((project) => {
            const on = skill.projectIds.includes(project.id);
            return (
              <label key={project.id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={busy}
                  onChange={() =>
                    save(
                      'projects',
                      on
                        ? skill.projectIds.filter((id) => id !== project.id)
                        : [...skill.projectIds, project.id],
                    )
                  }
                />
                {project.name}
              </label>
            );
          })}
          {projects.length > 0 && skill.projectIds.length === 0 && (
            <span className="text-muted-foreground">Tick a project, or this skill is used nowhere.</span>
          )}
        </fieldset>
      )}
    </li>
  );
}

// The user's own skills: folders of them on this computer or downloaded from GitHub, and where
// each skill applies.
export function SkillsSection() {
  const [folders, setFolders] = useState<SkillFolder[] | null>(null);
  const [path, setPath] = useState('');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  // What is being saved: 'add', the id of the repo being updated, or another change.
  const [doing, setDoing] = useState('');
  const busy = doing !== '';
  const loadProjects = useStore((state) => state.loadProjects);

  const run = useCallback(async (work: () => Promise<unknown>, what = 'change') => {
    setDoing(what);
    try {
      await work();
      setFolders(await api<SkillFolder[]>('GET', '/api/skills'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
    setDoing('');
  }, []);
  useEffect(() => {
    void run(loadProjects);
  }, [run, loadProjects]);

  const add = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api('POST', '/api/skills', { path });
      setPath('');
    }, 'add');
  };
  return (
    <section aria-label="Skills" className="mt-10">
      <h2 className="mt-10 mb-1 font-medium">Skills</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Add your own skills and choose where each one applies. Changes apply the next time a sandbox starts.
      </p>
      <form onSubmit={add} className="mb-1.5 flex gap-2">
        <input
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder="Folder path, GitHub repo or npx skills add line"
          aria-label="Skills to add"
          spellCheck={false}
          className={`${field} min-w-0 flex-1 font-mono`}
        />
        <button
          type="submit"
          disabled={busy || !path.trim()}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={14} aria-hidden />
          {doing === 'add' ? 'Adding…' : 'Add'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setPicking(true)}
          title="Pick a folder of skills on this computer"
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <FolderOpen size={14} aria-hidden />
          Browse
        </button>
      </form>
      <FolderPicker
        open={picking}
        onOpenChange={setPicking}
        title="Add a folder of skills"
        text="Open a folder on this computer that holds skills: folders with a SKILL.md file."
        action={(name) => `Add ${name}`}
        onPick={async (picked) => {
          await api('POST', '/api/skills', { path: picked });
          setFolders(await api<SkillFolder[]>('GET', '/api/skills'));
        }}
      />
      <ul className="mb-4 flex flex-col gap-1 text-xs text-muted-foreground">
        {FROM.map(({ icon: Icon, label, example, fits }) => (
          <li
            key={label}
            className={`flex items-center gap-1.5 ${fits(path.trim()) ? 'font-medium text-primary' : ''}`}
          >
            <Icon size={12} aria-hidden />
            <span className="w-24 shrink-0">{label}</span>
            <code className="font-mono opacity-80">{example}</code>
          </li>
        ))}
      </ul>
      {error && <p className="mb-4 text-sm text-destructive">{error}</p>}
      {folders?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No skills yet. A skill is a folder with a <code className="font-mono text-xs">SKILL.md</code> file
          in it.
        </p>
      )}
      {folders?.map((folder) => (
        <div key={folder.id} className="mb-4 overflow-hidden rounded-xl border bg-card/80 shadow-xs">
          <div className="flex items-center gap-3 border-b bg-muted/60 px-4 py-2">
            {folder.source ? (
              <a
                href={`https://github.com/${folder.source.replace('@', '/tree/')}`}
                target="_blank"
                rel="noreferrer"
                title={`From GitHub, downloaded to ${folder.path}`}
                className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-xs hover:underline"
              >
                <span className="truncate">{folder.source}</span>
                <ExternalLink size={12} aria-hidden className="shrink-0" />
              </a>
            ) : (
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={folder.path}>
                {folder.path}
              </span>
            )}
            <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              New skills start
              <select
                value={folder.scope}
                disabled={busy}
                onChange={(event) =>
                  run(() => api('PATCH', `/api/skills/${folder.id}`, { scope: event.target.value }))
                }
                className={`${field} py-1 text-xs`}
              >
                <option value="all">Everywhere</option>
                <option value="off">Off</option>
              </select>
            </label>
            {folder.source && (
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => api('POST', `/api/skills/${folder.id}/update`), folder.id)}
                title="Download the newest version"
                className="flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-background disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw size={12} aria-hidden className={doing === folder.id ? 'animate-spin' : ''} />
                {doing === folder.id ? 'Updating…' : 'Update'}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const sure = await confirmAction({
                  title: folder.source ? 'Remove this skill repo?' : 'Remove this skill folder?',
                  text: folder.source
                    ? `${folder.source} is removed from frencrew, with the copy it downloaded. The repo on GitHub is not touched.`
                    : `${folder.path} is removed from frencrew. The folder itself is not touched.`,
                  action: 'Remove',
                  destructive: true,
                });
                if (sure) void run(() => api('DELETE', `/api/skills/${folder.id}`));
              }}
              aria-label={`Remove ${folder.source ?? folder.path}`}
              title="Remove from frencrew"
              className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-background hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 size={14} />
            </button>
          </div>
          {folder.error && <p className="px-4 py-3 text-sm text-destructive">{folder.error}</p>}
          {!folder.error && folder.skills.length === 0 && (
            <p className="px-4 py-3 text-sm text-muted-foreground">No skills in this folder now.</p>
          )}
          <ul className="divide-y divide-border">
            {folder.skills.map((skill) => (
              <SkillRow
                key={skill.name}
                skill={skill}
                busy={busy}
                save={(scope, projectIds) =>
                  run(() =>
                    api('PUT', `/api/skills/${folder.id}/${encodeURIComponent(skill.name)}`, {
                      scope,
                      projectIds,
                    }),
                  )
                }
              />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
