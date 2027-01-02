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
import type { Thread, ThreadOptions } from '../shared/types.ts';
import { BROWSER, BROWSER_ABOUT, defaultBrowser, SETTINGS } from './browser.ts';

// What a conversation starts with, as picked. `model` names its CLI too: `codex:gpt-…` or `claude:…`.
export type Picked = {
  model: string;
  effort: string;
  approvals: Thread['approvals'];
  files: Thread['files'];
  network: Thread['network'];
  browser: Thread['browser'];
};
export const PICKED: Picked = {
  model: '',
  effort: '',
  approvals: 'auto',
  files: 'read_write',
  network: 'open',
  browser: 'local',
};
// What a new conversation starts with, as chosen in Settings.
export const fresh = (): Picked => ({ ...PICKED, browser: defaultBrowser() });

export const ACCESS = { ask: 'Ask first', auto: 'Auto', full: 'Full access' };

// Said only where it is not the usual Local only.
export const browserChip = (browser: Thread['browser']) =>
  browser === 'off' ? 'No browser' : browser === 'any' && `Browser: ${BROWSER.any.toLowerCase()}`;

// What the picks come to with the models the CLIs offer now. Nothing picked is the first model.
export function settle(options: ThreadOptions | null, picked: Picked) {
  const key =
    picked.model ||
    (options?.models[0] ? `claude:${options.models[0].value}` : `codex:${options?.codex?.models[0]?.value}`);
  const harness = options && key.startsWith('codex:') ? 'codex' : 'claude';
  const cli = harness === 'codex' ? options?.codex : options;
  const model = key.slice(harness.length + 1);
  // Some models take fewer reasoning levels than their CLI lists.
  const takes = cli?.models.find((m) => m.value === model)?.efforts;
  const efforts = (cli?.efforts ?? []).filter((e) => !takes || takes.includes(e.value));
  const effort = efforts.some((e) => e.value === picked.effort) ? picked.effort : '';
  return { key, harness, model, efforts, effort } as const;
}

// One of a few choices, all in view.
export function Choice<T extends string>(props: {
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
  const { key, harness, model, efforts, effort } = settle(options, value);
  const set = (change: Partial<Picked>) => props.onChange({ ...value, ...change });
  const groups = [
    ['claude', 'Claude', options.models],
    ['codex', 'Codex (OpenAI)', options.codex?.models ?? []],
  ] as const;
  const listed = groups.some(([cli, , models]) => cli === harness && models.some((m) => m.value === model));
  // An automation saved before Ask first was ruled out runs with Auto.
  const approvals = props.unattended && value.approvals === 'ask' ? 'auto' : value.approvals;
  const access = harness === 'codex' ? 'full' : approvals;
  // Offline, there is no website to open.
  const offline = value.network === 'offline';
  const browser = offline && value.browser === 'any' ? 'local' : value.browser;
  const level = efforts.find((e) => e.value === effort && e.value !== 'default');
  // What differs from a plain conversation, said on the button.
  const summary = [
    ACCESS[access],
    level && `${level.name} reasoning`,
    value.files === 'read_only' && 'Read-only',
    offline && 'Offline',
    options.browser && browserChip(browser),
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
                <SelectGroup key={cli}>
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
                : props.unattended
                  ? 'Auto: it decides what is risky. Full access: it never stops. Both stay inside the sandbox.'
                  : 'Ask first: it asks before it changes or runs anything. Auto: it asks only for what it judges risky. Full access: it never asks. All stay inside the sandbox.'
            }
          >
            {harness === 'codex' ? (
              <div className="text-sm">Full access</div>
            ) : (
              <Choice
                label="Access"
                value={approvals}
                options={
                  props.unattended
                    ? ([
                        ['auto', ACCESS.auto],
                        ['full', ACCESS.full],
                      ] as const)
                    : ([
                        ['ask', ACCESS.ask],
                        ['auto', ACCESS.auto],
                        ['full', ACCESS.full],
                      ] as const)
                }
                onChange={(approvals) => set({ approvals })}
              />
            )}
          </Row>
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
            text="Offline: the sandbox reaches the servers of Claude and Codex and nothing else. Set once, at the start."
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
          {options.browser && (
            <Row title="Browser" text={`${BROWSER_ABOUT[browser]} Set once, at the start.`}>
              <Choice
                label="Browser"
                value={browser}
                options={SETTINGS.filter(([setting]) => !(offline && setting === 'any'))}
                onChange={(browser) => set({ browser })}
              />
            </Row>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

// The access mode of a running conversation, which can change between messages.
// `locked`: a Codex conversation, which has full access and nothing else.
export function AccessPicker(props: {
  value: Thread['approvals'];
  locked?: boolean;
  onChange: (value: Thread['approvals']) => unknown;
}) {
  const [error, setError] = useState('');
  return (
    <>
      <Select
        value={props.locked ? 'full' : props.value}
        disabled={props.locked}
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
            props.locked
              ? 'Codex cannot ask before it acts inside a sandbox, so its conversations always have full access there. Files and Network settings still apply.'
              : 'Ask first: Claude asks before it changes or runs anything. Auto: Claude asks only for what it judges risky. Full access: it never asks. All three stay inside the sandbox.'
          }
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ask">{ACCESS.ask}</SelectItem>
          <SelectItem value="auto">{ACCESS.auto}</SelectItem>
          <SelectItem value="full">{ACCESS.full}</SelectItem>
        </SelectContent>
      </Select>
      {error && <span className="text-sm text-destructive">{error}</span>}
    </>
  );
}

// The model and reasoning level of a running conversation, which can change between messages.
// Only its own CLI's models are offered: the session lives in that CLI.
export function ModelPicker(props: {
  thread: Pick<Thread, 'harness' | 'model' | 'effort'>;
  options: ThreadOptions | null;
  onChange: (change: { model: string; effort: string | null }) => unknown;
}) {
  const { thread, options } = props;
  const [error, setError] = useState('');
  const picked = (model: string) => ({
    ...PICKED,
    model: `${thread.harness}:${model}`,
    effort: thread.effort ?? '',
  });
  const { efforts, effort } = settle(options, picked(thread.model));
  const models = (thread.harness === 'codex' ? options?.codex?.models : options?.models) ?? [];
  const change = async (next: { model: string; effort: string | null }) => {
    setError('');
    try {
      await props.onChange(next);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };
  return (
    <>
      <Select
        value={thread.model}
        disabled={!options}
        // A level the new model does not take goes back to the default.
        onValueChange={(model) => change({ model, effort: settle(options, picked(model)).effort || null })}
      >
        <SelectTrigger
          size="sm"
          aria-label="Model"
          title="The model answers from your next message on. Models of the other CLI need a new conversation."
          className="max-w-48 cursor-pointer"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {!models.some((m) => m.value === thread.model) && (
            <SelectItem value={thread.model}>{thread.model}</SelectItem>
          )}
          {models.map((m) => (
            <SelectItem key={m.value} value={m.value} title={m.description}>
              {m.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={effort || 'default'}
        disabled={!options}
        onValueChange={(next) => change({ model: thread.model, effort: next === 'default' ? null : next })}
      >
        <SelectTrigger
          size="sm"
          aria-label="Reasoning level"
          title="How hard the model thinks before it answers. Higher is slower."
          className="cursor-pointer"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {!efforts.some((e) => e.value === 'default') && <SelectItem value="default">Default</SelectItem>}
          {efforts.map((e) => (
            <SelectItem key={e.value} value={e.value}>
              {e.value === 'default' ? 'Default' : e.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error && <span className="text-sm text-destructive">{error}</span>}
    </>
  );
}
