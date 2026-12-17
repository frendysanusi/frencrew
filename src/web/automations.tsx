import { Link } from '@tanstack/react-router';
import { Clock, Pencil, Play, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Switch } from '@/components/ui/switch.tsx';
import type { Automation, Automations, Branches } from '../shared/types.ts';
import { api, useStore } from './client.ts';
import { confirmAction } from './confirm.tsx';
import { Empty } from './layout.tsx';
import { PICKED, type Picked, SettingsPickers, settle } from './pickers.tsx';
import { primary, SignInCard, secondary } from './signin.tsx';
import { threadLink, useThreadOptions } from './thread.tsx';

// Monday first, as numbers the server counts from Sunday.
const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const;
const MAX_RUNS = 20;
const input = 'rounded-lg border border-input bg-background/60 px-3 py-2 text-sm';
const icon =
  'shrink-0 cursor-pointer rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50';
const STATUS = { working: 'working', needs_you: 'needs you', done: 'done', failed: 'failed' };

const when = (a: Automation) =>
  `${
    a.days.length === 7
      ? 'Every day'
      : DAYS.filter(([n]) => a.days.includes(n))
          .map(([, name]) => name)
          .join(', ')
  } at ${a.time}`;

export function AutomationsPage() {
  const [listed, setListed] = useState<Automations | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  // The automation in the form: one being changed, or a new one.
  const [editing, setEditing] = useState<Automation | 'new' | null>(null);
  const threads = useStore((s) => s.threads);
  const projects = useStore((s) => s.projects);

  const load = useCallback(
    () =>
      api<Automations>('GET', '/api/automations').then(
        (found) => {
          setListed(found);
          setLoadError('');
        },
        (e: Error) => setLoadError(e.message),
      ),
    [],
  );
  // No message announces a run, so the list is read again now and then.
  useEffect(() => {
    void load();
    const timer = setInterval(load, 30_000);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    await work().catch((e: Error) => setError(e.message));
    await load();
    setBusy(false);
  };

  const left = listed?.runsLeft ?? MAX_RUNS;
  return (
    <div className="mx-auto max-w-3xl p-8 max-sm:p-4">
      <div className="mb-1 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Automations</h1>
        {!editing && (
          <button type="button" className={primary} onClick={() => setEditing('new')}>
            New automation
          </button>
        )}
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        A message that is sent on its own, on the days and at the time you pick. Each run is a new
        conversation. frencrew has to be running at that time: a run that was missed is skipped.
      </p>
      {editing && (
        <AutomationForm
          key={editing === 'new' ? 'new' : editing.id}
          automation={editing === 'new' ? undefined : editing}
          onDone={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
      {(error || loadError) && <p className="mb-2 text-sm text-destructive">{error || loadError}</p>}
      {listed && listed.automations.length === 0 && !editing && (
        <Empty
          icon={Clock}
          title="No automations yet"
          text="Make one for something you ask for regularly: a morning summary, a weekly check of a repo."
        >
          <button type="button" className={primary} onClick={() => setEditing('new')}>
            New automation
          </button>
        </Empty>
      )}
      {listed && listed.automations.length > 0 && (
        <>
          <p className={`mb-2 text-sm ${left ? 'text-muted-foreground' : 'text-destructive'}`}>
            {left
              ? `${left} of ${MAX_RUNS} runs left today, over all automations.`
              : `All ${MAX_RUNS} runs for today are used. Runs start again tomorrow.`}
          </p>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card/80 shadow-xs">
            {listed.automations.map((a) => {
              const project = projects.find((p) => p.id === a.projectId);
              const thread = threads.find((t) => t.id === a.lastRun?.threadId);
              return (
                <li key={a.id} className="flex items-start gap-3 px-4 py-3 max-sm:flex-wrap">
                  <Switch
                    checked={a.enabled}
                    disabled={busy}
                    aria-label={`${a.name}: on`}
                    title={a.enabled ? 'On. Click to pause it.' : 'Off. Click to turn it on.'}
                    className="mt-0.5 shrink-0 cursor-pointer"
                    onCheckedChange={(enabled) =>
                      run(() => api('PATCH', `/api/automations/${a.id}`, { enabled }))
                    }
                  />
                  <div className={`min-w-0 flex-1 ${a.enabled ? '' : 'opacity-60'}`}>
                    <div className="truncate text-sm font-medium">{a.name}</div>
                    <div className="truncate text-sm text-muted-foreground">
                      {when(a)} · {project ? `${project.name} (${a.branch})` : 'Assistant'} · {a.model}
                      {!a.enabled && ' · Off'}
                    </div>
                    {a.lastRun && (
                      <div
                        className={`mt-1 text-sm ${a.lastRun.error ? 'text-destructive' : 'text-muted-foreground'}`}
                      >
                        Last run{' '}
                        {new Date(a.lastRun.at).toLocaleString([], {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                        {a.lastRun.error && `: ${a.lastRun.error}`}
                        {thread && (
                          <>
                            {' · '}
                            <Link {...threadLink(thread)} className="text-primary underline">
                              Open ({STATUS[thread.status]})
                            </Link>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className={`${secondary} inline-flex shrink-0 items-center gap-1.5`}
                    disabled={busy || !left}
                    title={left ? 'Start a run now. It counts toward today’s runs.' : 'No runs left today.'}
                    onClick={() => run(() => api('POST', `/api/automations/${a.id}/run`))}
                  >
                    <Play size={14} aria-hidden />
                    Run now
                  </button>
                  <button
                    type="button"
                    className={icon}
                    disabled={busy}
                    title="Edit"
                    aria-label={`Edit ${a.name}`}
                    onClick={() => setEditing(a)}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    type="button"
                    className={icon}
                    disabled={busy}
                    title="Delete"
                    aria-label={`Delete ${a.name}`}
                    onClick={async () => {
                      const sure = await confirmAction({
                        title: `Delete ${a.name}?`,
                        text: 'Its past conversations stay.',
                        action: 'Delete',
                        destructive: true,
                      });
                      if (!sure) return;
                      if (editing !== 'new' && editing?.id === a.id) setEditing(null);
                      void run(() => api('DELETE', `/api/automations/${a.id}`));
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function AutomationForm({ automation, onDone }: { automation?: Automation; onDone: () => void }) {
  const projects = useStore((s) => s.projects);
  const { options, error: optionsError, signedOut, reload } = useThreadOptions();
  const [name, setName] = useState(automation?.name ?? '');
  const [message, setMessage] = useState(automation?.message ?? '');
  const [projectId, setProjectId] = useState(automation?.projectId ?? '');
  const [branch, setBranch] = useState(automation?.branch ?? '');
  const [branches, setBranches] = useState<Branches | null>(null);
  const [days, setDays] = useState<number[]>(automation?.days ?? [1, 2, 3, 4, 5]);
  const [time, setTime] = useState(automation?.time ?? '09:00');
  const [picked, setPicked] = useState<Picked>(
    automation
      ? {
          model: `${automation.harness}:${automation.model}`,
          effort: automation.effort ?? '',
          // One saved before Ask first was ruled out is changed to Auto, which is what the server takes.
          approvals: (automation.approvals as string) === 'ask' ? 'auto' : automation.approvals,
          files: automation.files,
          network: automation.network,
        }
      : { ...PICKED, approvals: 'auto' },
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setBranches(null);
    if (!projectId) return;
    let current = true;
    api<Branches>('GET', `/api/projects/${projectId}/branches`).then(
      (found) => {
        if (!current) return;
        setBranches(found);
        setBranch((had) => (found.branches.includes(had) ? had : (found.current ?? found.branches[0] ?? '')));
      },
      (e: Error) => current && setError(e.message),
    );
    return () => {
      current = false;
    };
  }, [projectId]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const { harness, model, effort } = settle(options, picked);
    setBusy(true);
    setError('');
    try {
      await api(automation ? 'PATCH' : 'POST', `/api/automations${automation ? `/${automation.id}` : ''}`, {
        name,
        message,
        projectId: projectId || null,
        branch: projectId ? branch : null,
        harness,
        model,
        effort: effort || null,
        approvals: picked.approvals,
        files: picked.files,
        network: picked.network,
        days,
        time,
      });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const ready = options && name.trim() && message.trim() && days.length > 0 && time && (!projectId || branch);
  return (
    <form onSubmit={save} className="mb-6 flex flex-col gap-4 rounded-xl border bg-card/80 p-5 shadow-xs">
      <div className="text-sm font-medium">{automation ? `Edit ${automation.name}` : 'New automation'}</div>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Name
        <input
          className={`${input} font-normal`}
          placeholder="Morning check"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Message
        <textarea
          className={`${input} min-h-24 font-normal`}
          placeholder="What should it do each time?"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <div className="flex flex-col gap-1.5 text-sm font-medium">
        Where
        <div className="flex flex-wrap gap-2 font-normal">
          <select
            aria-label="Where it runs"
            className={input}
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              // The branches of the other project are not this one's.
              setBranch('');
            }}
          >
            <option value="">Assistant (empty workspace)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                Project: {p.name}
              </option>
            ))}
          </select>
          {projectId && branches && (
            <select
              aria-label="Branch"
              title="Each run works on a copy of this branch at its newest commit."
              className={`${input} max-w-48`}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            >
              {branches.branches.map((b) => (
                <option key={b} value={b}>
                  Branch: {b}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-1.5 text-sm font-medium">
        Model and access
        {signedOut && <SignInCard onClose={reload} />}
        {optionsError && <p className="font-normal text-destructive">{optionsError}</p>}
        {options ? (
          <div className="flex flex-wrap gap-2 font-normal">
            <SettingsPickers options={options} value={picked} unattended onChange={setPicked} />
          </div>
        ) : (
          !signedOut &&
          !optionsError && <p className="font-normal text-muted-foreground">Asking for the models…</p>
        )}
        <p className="font-normal text-muted-foreground">
          Nobody is there to answer when it runs, so Ask first is not offered.
        </p>
      </div>
      <fieldset className="flex flex-col gap-1.5 text-sm">
        <legend className="mb-1.5 font-medium">When</legend>
        <div className="flex flex-wrap items-center gap-2">
          {DAYS.map(([n, label]) => {
            const on = days.includes(n);
            return (
              <button
                key={n}
                type="button"
                aria-pressed={on}
                className={`cursor-pointer rounded-md border px-2.5 py-1.5 text-sm ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}
                onClick={() => setDays(on ? days.filter((d) => d !== n) : [...days, n])}
              >
                {label}
              </button>
            );
          })}
          <span className="text-muted-foreground">at</span>
          <input
            type="time"
            aria-label="Time"
            required
            className={input}
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        <p className="text-muted-foreground">This computer's time.</p>
      </fieldset>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className={primary} disabled={busy || !ready}>
          {automation ? 'Save' : 'Create automation'}
        </button>
      </div>
    </form>
  );
}
