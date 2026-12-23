import { SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx';
import type { Harness, Thread, ThreadOptions } from '../shared/types.ts';

// What a conversation starts with, as picked. `model` names its harness too: `claude:…`,
// `codex:gpt-…` or `frennn:provider/model`.
export type Picked = {
  model: string;
  effort: string;
  approvals: Thread['approvals'];
  files: Thread['files'];
  network: Thread['network'];
};
export const PICKED: Picked = {
  model: '',
  effort: '',
  approvals: 'ask',
  files: 'read_write',
  network: 'open',
};

export const ACCESS = { ask: 'Ask first', auto: 'Auto', full: 'Full access' };

// What the picks come to with the models offered now. Nothing picked is the first model.
// `unattended`: an automation's run, where nobody is there to be asked.
export function settle(options: ThreadOptions | null, picked: Picked, unattended = false) {
  const first = options?.models[0]
    ? `claude:${options.models[0].value}`
    : options?.codex?.models[0]
      ? `codex:${options.codex.models[0].value}`
      : `frennn:${options?.frennn?.models[0]?.value}`;
  const key = picked.model || first;
  const harness: Harness =
    (options && (['codex', 'frennn'] as const).find((other) => key.startsWith(`${other}:`))) || 'claude';
  const cli = harness === 'claude' ? options : options?.[harness];
  const model = key.slice(harness.length + 1);
  // Some models take fewer reasoning levels than their CLI lists.
  const takes = cli?.models.find((m) => m.value === model)?.efforts;
  const efforts = (cli?.efforts ?? []).filter((e) => !takes || takes.includes(e.value));
  const effort = efforts.some((e) => e.value === picked.effort) ? picked.effort : '';
  // The access modes this harness has here. One it lacks becomes the nearest it has: Codex cannot
  // ask inside a sandbox, frennn has no Auto, and an automation has nobody to ask.
  const modes: Thread['approvals'][] =
    harness === 'codex' || (harness === 'frennn' && unattended)
      ? ['full']
      : harness === 'frennn'
        ? ['ask', 'full']
        : unattended
          ? ['auto', 'full']
          : ['ask', 'auto', 'full'];
  const approvals = modes.includes(picked.approvals) ? picked.approvals : (modes[0] ?? 'full');
  return { key, harness, model, efforts, effort, modes, approvals } as const;
}

// One of a few choices, all in view.
function Choice<T extends string>(props: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={props.label} className="inline-flex gap-1 rounded-lg border p-1">
      {props.options.map(([value, label]) => (
        <Button
          key={value}
          type="button"
          role="radio"
          aria-checked={props.value === value}
          variant={props.value === value ? 'default' : 'ghost'}
          size="sm"
          className="h-7 cursor-pointer px-2.5"
          onClick={() => props.onChange(value)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

const Row = (props: { title: string; text: string; children: ReactNode }) => (
  <div className="flex flex-col gap-1.5">
    <div className="text-sm font-medium">{props.title}</div>
    {props.children}
    <p className="text-xs text-muted-foreground">{props.text}</p>
  </div>
);

// The model, and behind one button the settings a conversation starts with: where a conversation
// starts, and in an automation. `unattended`: an automation's run, where nobody is there to be asked.
export function SettingsPickers(props: {
  options: ThreadOptions;
  value: Picked;
  unattended?: boolean;
  onChange: (value: Picked) => void;
}) {
  const { options, value } = props;
  const { key, harness, model, efforts, effort, modes, approvals } = settle(options, value, props.unattended);
  const set = (change: Partial<Picked>) => props.onChange({ ...value, ...change });
  // frennn's models in a group for each provider, so one model at two of them can be told apart.
  const provided = options.frennn?.models ?? [];
  const groups = [
    ['claude', 'Claude', options.models],
    ['codex', 'Codex (OpenAI)', options.codex?.models ?? []],
    ...[...new Set(provided.map((m) => m.description))].map(
      (provider) =>
        ['frennn', `frennn · ${provider}`, provided.filter((m) => m.description === provider)] as const,
    ),
  ] as const;
  const listed = groups.some(([cli, , models]) => cli === harness && models.some((m) => m.value === model));
  const level = efforts.find((e) => e.value === effort && e.value !== 'default');
  // What differs from a plain conversation, said on the button.
  const summary = [
    ACCESS[approvals],
    level && `${level.name} reasoning`,
    value.files === 'read_only' && 'Read-only',
    value.network === 'offline' && 'Offline',
  ].filter(Boolean);
  return (
    <>
      <Select value={key} onValueChange={(next) => set({ model: next })}>
        <SelectTrigger size="sm" aria-label="Model" className="max-w-56 cursor-pointer">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {!listed && <SelectItem value={key}>{model} (not offered now)</SelectItem>}
          {groups.map(
            ([cli, label, models]) =>
              models.length > 0 && (
                <SelectGroup key={label}>
                  <SelectLabel>{label}</SelectLabel>
                  {models.map((m) => (
                    <SelectItem key={m.value} value={`${cli}:${m.value}`} title={m.description}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ),
          )}
        </SelectContent>
      </Select>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Settings"
            className="cursor-pointer font-normal"
          >
            <SlidersHorizontal aria-hidden />
            {summary.join(' · ')}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={12}
          className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col gap-4 overflow-y-auto"
        >
          <Row
            title="Access"
            text={
              harness === 'codex'
                ? 'Codex cannot ask before it acts inside a sandbox, so it always has full access there.'
                : harness === 'frennn'
                  ? props.unattended
                    ? 'frennn asks or it does not, and nobody is there to answer a run. So a run has full access, inside the sandbox.'
                    : 'Ask first: it asks before it changes or runs anything. Full access: it never asks. Both stay inside the sandbox.'
                  : props.unattended
                    ? 'Auto: it decides what is risky. Full access: it never stops. Both stay inside the sandbox.'
                    : 'Ask first: it asks before it changes or runs anything. Auto: it asks only for what it judges risky. Full access: it never asks. All stay inside the sandbox.'
            }
          >
            {modes.length === 1 ? (
              <div className="text-sm">Full access</div>
            ) : (
              <Choice
                label="Access"
                value={approvals}
                options={modes.map((mode) => [mode, ACCESS[mode]] as const)}
                onChange={(approvals) => set({ approvals })}
              />
            )}
          </Row>
          {efforts.length > 0 && (
            <Row title="Reasoning" text="How hard the model thinks before it answers. Higher is slower.">
              <Select
                value={effort || 'default'}
                onValueChange={(next) => set({ effort: next === 'default' ? '' : next })}
              >
                <SelectTrigger size="sm" aria-label="Reasoning level" className="cursor-pointer">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!efforts.some((e) => e.value === 'default') && (
                    <SelectItem value="default">Default</SelectItem>
                  )}
                  {efforts.map((e) => (
                    <SelectItem key={e.value} value={e.value}>
                      {e.value === 'default' ? 'Default' : e.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>
          )}
          <Row
            title="Files"
            text="Read-only: nothing in the workspace can be changed. Set once, at the start."
          >
            <Choice
              label="Files"
              value={value.files}
              options={[
                ['read_write', 'Read-write'],
                ['read_only', 'Read-only'],
              ]}
              onChange={(files) => set({ files })}
            />
          </Row>
          <Row
            title="Network"
            text="Offline: the sandbox reaches the servers of Claude, Codex and your providers and nothing else. Set once, at the start."
          >
            <Choice
              label="Network"
              value={value.network}
              options={[
                ['open', 'Open'],
                ['offline', 'Offline'],
              ]}
              onChange={(network) => set({ network })}
            />
          </Row>
        </PopoverContent>
      </Popover>
    </>
  );
}

// The access mode of a running conversation, which can change between messages. A Codex
// conversation has full access and nothing else, and frennn has no Auto.
export function AccessPicker(props: {
  value: Thread['approvals'];
  harness: Harness;
  onChange: (value: Thread['approvals']) => unknown;
}) {
  const [error, setError] = useState('');
  const locked = props.harness === 'codex';
  return (
    <>
      <Select
        value={locked ? 'full' : props.value}
        disabled={locked}
        onValueChange={async (next) => {
          setError('');
          try {
            await props.onChange(next as Thread['approvals']);
          } catch (failure) {
            setError((failure as Error).message);
          }
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label="Access"
          className="cursor-pointer"
          title={
            locked
              ? 'Codex cannot ask before it acts inside a sandbox, so its conversations always have full access there. Files and Network settings still apply.'
              : props.harness === 'frennn'
                ? 'Ask first: frennn asks before it changes or runs anything. Full access: it never asks. Both stay inside the sandbox.'
                : 'Ask first: Claude asks before it changes or runs anything. Auto: Claude asks only for what it judges risky. Full access: it never asks. All three stay inside the sandbox.'
          }
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ask">{ACCESS.ask}</SelectItem>
          {props.harness !== 'frennn' && <SelectItem value="auto">{ACCESS.auto}</SelectItem>}
          <SelectItem value="full">{ACCESS.full}</SelectItem>
        </SelectContent>
      </Select>
      {error && <span className="text-sm text-destructive">{error}</span>}
    </>
  );
}
