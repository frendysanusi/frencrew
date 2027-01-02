import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import type { Limit, PlanUsage, SignInStatus, Thread } from '../shared/types.ts';
import { api, useStore } from './client.ts';
import { ago } from './sidebar.tsx';
import { SIGN_IN } from './signin.tsx';

const CLIS = ['claude', 'codex'] as const;

const leftOf = (limit: Limit) => Math.round(100 - limit.used);
// Amber when a fifth or less is left, red when almost nothing is. The number is always beside it.
const bar = (left: number) => (left <= 5 ? 'bg-destructive' : left <= 20 ? 'bg-amber-500' : 'bg-primary');
const ink = (left: number) =>
  left <= 5 ? 'text-destructive' : left <= 20 ? 'text-amber-600 dark:text-amber-400' : '';
const working = (threads: Thread[]) => threads.filter((t) => t.status === 'working').length;

function Bar({ left, className = '' }: { left: number | null; className?: string }) {
  return (
    <span
      aria-hidden
      className={`block h-1 overflow-hidden rounded-full bg-muted-foreground/20 ${className}`}
    >
      {left !== null && (
        <span className={`block h-full rounded-full ${bar(left)}`} style={{ width: `${left}%` }} />
      )}
    </span>
  );
}

// How much of each plan is left, above Settings: per CLI the limit closest to running out, and
// every limit on a click. `full`: inside the phone's drawer, where the sidebar is never a rail.
export function Usage(props: { status: SignInStatus | null; now: number; full?: boolean }) {
  const { status, now, full } = props;
  const ready = status?.image === 'ready';
  const claude = ready && status.claude;
  const codex = ready && status.codex;
  const [usage, setUsage] = useState<PlanUsage | null>(null);
  const [reading, setReading] = useState(false);
  const read = useCallback(async (fresh = false) => {
    setReading(true);
    try {
      setUsage(await api<PlanUsage>('GET', `/api/threads/usage${fresh ? '?fresh=1' : ''}`));
    } finally {
      setReading(false);
    }
  }, []);
  // Asked only while a CLI is signed in: asking starts a sandbox, and a build of its image when
  // there is none. And only when there is a reason to look: the page opens or is come back to, or
  // a turn ended and used some of the plan. Nothing is asked on a timer, and the server keeps an
  // answer for five minutes.
  useEffect(() => {
    if (!claude && !codex) return;
    const quietly = () => void read().catch(() => {});
    const back = () => document.visibilityState === 'visible' && quietly();
    quietly();
    document.addEventListener('visibilitychange', back);
    const unsubscribe = useStore.subscribe((s, before) => {
      if (working(s.threads) < working(before.threads)) quietly();
    });
    return () => {
      document.removeEventListener('visibilitychange', back);
      unsubscribe();
    };
  }, [claude, codex, read]);

  // The CLIs that are signed in: all of them until the first answer, then those it is about.
  const rows = CLIS.filter((cli) => ({ claude, codex })[cli] && (!usage || usage[cli])).map((cli) => {
    const found = usage?.[cli];
    const left = found?.limits.length ? Math.min(...found.limits.map(leftOf)) : null;
    const said = left !== null ? `${left}% left` : found ? 'not reported' : 'reading…';
    return { cli, label: SIGN_IN[cli].label, found, left, said };
  });
  if (rows.length === 0) return null;
  const known = rows.flatMap(({ left }) => (left === null ? [] : [left]));
  const least = known.length ? Math.min(...known) : null;
  const at = Math.min(...rows.flatMap(({ found }) => (found ? [found.at] : [])));
  const summary = `Plan usage: ${rows.map(({ label, said }) => `${label} ${said}`).join(', ')}`;
  const refresh = () =>
    read(true).catch((error: Error) => toast.error(`Could not read the limits: ${error.message}`));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={summary}
          title={summary}
          className={`mb-1 flex w-full cursor-pointer flex-col gap-1.5 rounded-md px-2 py-2 text-xs text-muted-foreground hover:bg-accent ${full ? '' : 'max-[900px]:px-0'}`}
        >
          {rows.map(({ cli, label, left, said }) => (
            <span key={cli} className={`flex items-center gap-2 ${full ? '' : 'max-[900px]:hidden'}`}>
              <span className="w-11 shrink-0 text-left">{label}</span>
              <Bar left={left} className="min-w-0 flex-1" />
              <span className={`shrink-0 tabular-nums ${left === null ? '' : ink(left)}`}>{said}</span>
            </span>
          ))}
          {/* In the rail there is room for one number: the least that is left of any limit. */}
          {!full && (
            <span className="hidden flex-col items-center gap-1 max-[900px]:flex">
              <span className={`tabular-nums ${least === null ? '' : ink(least)}`}>
                {least === null ? '…' : `${least}%`}
              </span>
              <Bar left={least} className="w-6" />
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={12}
        aria-label="Plan usage"
        className="flex max-h-(--radix-popover-content-available-height) flex-col gap-4 overflow-y-auto text-sm"
      >
        {rows.map(({ cli, label, found }) => (
          <section key={cli} className="flex flex-col gap-2.5">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</h3>
            {!found && <p className="text-muted-foreground">Reading…</p>}
            {found?.limits.length === 0 && (
              <p className="text-muted-foreground">
                {label} did not report its limits.
                {found.error && <span className="mt-1 block text-xs">{found.error}</span>}
              </p>
            )}
            {found?.limits.map((limit) => (
              <div key={limit.label} className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate" title={limit.label}>
                    {limit.label}
                  </span>
                  <span className={`shrink-0 tabular-nums ${ink(leftOf(limit))}`}>{leftOf(limit)}% left</span>
                </div>
                <Bar left={leftOf(limit)} />
                {limit.resetsAt !== null && (
                  <span className="text-xs text-muted-foreground">
                    resets{' '}
                    {new Date(limit.resetsAt).toLocaleString([], {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </span>
                )}
              </div>
            ))}
          </section>
        ))}
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <span className="text-xs text-muted-foreground">
            {Number.isFinite(at) && (ago(at, now) === 'now' ? 'Read just now' : `Read ${ago(at, now)} ago`)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="cursor-pointer"
            disabled={reading}
            onClick={refresh}
          >
            <RefreshCw className={reading ? 'animate-spin' : ''} aria-hidden />
            {reading ? 'Reading…' : 'Refresh'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
