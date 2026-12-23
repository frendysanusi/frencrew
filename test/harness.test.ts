import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { serve } from '../sandbox/harness/agent.ts';
import { findSkills, locate, TOOLS } from '../sandbox/harness/tools.ts';
import { AcpError, type AcpHandlers, connectAcp } from '../src/server/acp.ts';
import { finish, newTurn, translate } from '../src/server/translate.ts';

const PROVIDER = {
  openrouter: {
    options: { baseURL: 'https://provider.test/v1/', apiKey: 'sk-test' },
    models: { 'meta/llama:free': { name: 'Llama' }, 'other/model:free': {} },
  },
};
const MODEL = 'openrouter/meta/llama:free';

type Reply = Response | ((init: RequestInit) => Response);
const stream = (...chunks: object[]) =>
  new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`);
const says = (...texts: string[]) =>
  stream(...texts.map((content) => ({ choices: [{ delta: { content } }] })));
const call = (name: string, args: unknown, id = 'call-1', index = 0) => ({
  choices: [
    {
      delta: {
        tool_calls: [
          {
            index,
            id,
            function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
          },
        ],
      },
    },
  ],
});
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'frennn-')));
const allow: AcpHandlers['onPermission'] = () => 'allow';

// The harness, driven by the server's own ACP client, with a provider that gives `replies` in turn.
async function start(
  replies: Reply[],
  onPermission = allow,
  home = tmp(),
  work = tmp(),
  wait: (ms: number) => Promise<unknown> = async () => {},
) {
  const toAgent = new PassThrough();
  const fromAgent = new PassThrough();
  const requests: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  serve(toAgent, fromAgent, {
    home,
    wait,
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(init.body as string),
      });
      const reply = replies.shift();
      if (!reply) throw new Error('connection refused');
      return typeof reply === 'function' ? reply(init) : reply;
    }) as typeof fetch,
  });
  const updates: Record<string, unknown>[] = [];
  const acp = connectAcp(
    { stdin: toAgent, output: fromAgent, exited: new Promise(() => {}) },
    { onUpdate: (update) => updates.push(update), onPermission, onQuestion: () => ({ action: 'cancel' }) },
  );
  await acp.call('initialize', { protocolVersion: 1, _meta: { provider: PROVIDER } });
  const session = { cwd: work, mcpServers: [] };
  const open = async (resume?: string) => {
    const started = resume
      ? await acp.call('session/resume', { sessionId: resume, ...session })
      : await acp.call('session/new', session);
    const sessionId = resume ?? String(started.sessionId);
    await acp.call('session/set_config_option', { sessionId, configId: 'model', value: MODEL });
    return { sessionId, started };
  };
  const prompt = (sessionId: string, text: string) =>
    acp.call<{ stopReason: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  // What the server would put in the conversation.
  const items = () => {
    const turn = newTurn();
    const changes = [...updates.flatMap((update) => translate(turn, update)), ...finish(turn)];
    const byId = new Map(changes.flatMap((c) => ('item' in c ? [[c.item.id, c.item] as const] : [])));
    return [...byId.values()];
  };
  const said = () =>
    items()
      .flatMap((item) => (item.kind === 'assistant' ? [item.text] : []))
      .join('');
  // The conversation as the provider was sent it in request number `at`.
  const sent = (at: number) => (requests[at]?.body.messages ?? []) as { role: string; content: string }[];
  // The names of the tools the provider was offered in request number `at`.
  const tools = (at: number) =>
    ((requests[at]?.body.tools ?? []) as { function: { name: string } }[]).map((tool) => tool.function.name);
  return { acp, home, work, requests, updates, open, prompt, items, said, sent, tools };
}

describe('harness', () => {
  it('streams an answer from the model the thread picked', async () => {
    const h = await start([says('Hel', 'lo.')]);
    const { sessionId, started } = await h.open();
    expect(started.configOptions).toMatchObject([
      {
        id: 'model',
        options: [
          { value: MODEL, name: 'Llama' },
          { value: 'openrouter/other/model:free', name: 'other/model:free' },
        ],
      },
    ]);
    expect(await h.prompt(sessionId, 'Hi')).toEqual({ stopReason: 'end_turn' });
    expect(h.said()).toBe('Hello.');
    const [request] = h.requests;
    expect(request?.url).toBe('https://provider.test/v1/chat/completions');
    expect(request?.headers.authorization).toBe('Bearer sk-test');
    expect(request?.body).toMatchObject({ model: 'meta/llama:free', stream: true });
    expect(h.sent(0).map((m) => m.role)).toEqual(['system', 'user']);
    // Every tool but the one for skills, of which this conversation has none.
    expect(h.tools(0)).toEqual(Object.keys(TOOLS).filter((name) => name !== 'skill'));
  });

  it('writes a file once the user allows it, and tells the model what happened', async () => {
    const asked: unknown[] = [];
    const h = await start(
      [stream(call('write', { path: 'a/note.txt', content: 'one\n' })), says('Done.')],
      (r) => {
        asked.push(r);
        return 'allow';
      },
    );
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Write a note');
    expect(readFileSync(join(h.work, 'a/note.txt'), 'utf8')).toBe('one\n');
    expect(asked).toMatchObject([
      {
        toolCall: { toolCallId: expect.any(String), title: 'Write a/note.txt' },
        options: [{ kind: 'allow_once' }, { kind: 'allow_always' }, { kind: 'reject_once' }],
      },
    ]);
    expect(h.items()).toMatchObject([
      {
        kind: 'tool',
        tool: 'edit',
        status: 'completed',
        title: 'Write a/note.txt',
        output: 'Wrote a/note.txt.',
        diffs: [{ path: join(h.work, 'a/note.txt'), oldText: null, newText: 'one\n' }],
      },
      { kind: 'assistant', text: 'Done.' },
    ]);
    expect(h.sent(1).slice(2)).toEqual([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'write', arguments: '{"path":"a/note.txt","content":"one\\n"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', content: 'Wrote a/note.txt.' },
    ]);
  });

  it('leaves the file alone when the user says no', async () => {
    const h = await start(
      [stream(call('write', { path: 'note.txt', content: 'x' })), says('Okay.')],
      () => 'deny',
    );
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Write a note');
    expect(existsSync(join(h.work, 'note.txt'))).toBe(false);
    expect(h.items()[0]).toMatchObject({ status: 'failed', output: 'The user did not allow this.' });
  });

  it('asks once for a tool the user always allows, and never for reading', async () => {
    let asked = 0;
    const h = await start(
      [
        stream(
          call('write', { path: 'a.txt', content: 'a' }, 'c1', 0),
          call('write', { path: 'b.txt', content: 'b' }, 'c2', 1),
        ),
        stream(call('read', { path: 'a.txt' }, 'c3')),
        says('Done.'),
      ],
      () => {
        asked++;
        return 'always';
      },
    );
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Write two notes');
    expect(asked).toBe(1);
    expect(readFileSync(join(h.work, 'b.txt'), 'utf8')).toBe('b');
    expect(h.items().map((item) => item.kind === 'tool' && item.output)).toEqual([
      'Wrote a.txt.',
      'Wrote b.txt.',
      'a',
      false,
    ]);
  });

  it('puts together a call that arrives in pieces', async () => {
    const piece = (fn: object, id?: string) => ({
      choices: [{ delta: { tool_calls: [{ index: 0, id, function: fn }] } }],
    });
    const h = await start([
      stream(
        piece({ name: 'glob', arguments: '' }, 'c1'),
        piece({ arguments: '{"patt' }),
        piece({ arguments: 'ern":"*.md"}' }),
      ),
      says('One file.'),
    ]);
    writeFileSync(join(h.work, 'README.md'), '');
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'List the docs');
    expect(h.items()[0]).toMatchObject({ tool: 'search', status: 'completed', output: 'README.md' });
  });

  it('tells the model about a call it cannot run, and carries on', async () => {
    const h = await start([
      stream(
        call('write', '{"path": "a.txt", "cont', 'c1', 0),
        call('fly', {}, 'c2', 1),
        call('read', { path: 7 }, 'c3', 2),
      ),
      says('Sorry.'),
    ]);
    const { sessionId } = await h.open();
    expect(await h.prompt(sessionId, 'Go')).toEqual({ stopReason: 'end_turn' });
    expect(
      h
        .sent(1)
        .slice(3)
        .map((m) => m.content),
    ).toEqual([
      'The arguments were not a JSON object. Send the call again.',
      'There is no tool named fly.',
      '`path` must be text.',
    ]);
    expect(h.items().map((item) => item.kind === 'tool' && item.status)).toEqual([
      'failed',
      'failed',
      'failed',
      false,
    ]);
  });

  it('waits once when the provider says slow down', async () => {
    const limited = () => new Response('slow down', { status: 429, headers: { 'retry-after': '2' } });
    const h = await start([limited(), says('Hello.'), limited(), limited()]);
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Hi');
    expect(h.said()).toBe('Hello.');
    h.updates.length = 0;
    // The turn ended, and not well: the server marks the conversation failed.
    expect(await h.prompt(sessionId, 'Again')).toEqual({ stopReason: 'end_turn', _meta: { failed: true } });
    expect(h.said()).toBe("The provider's request limit is reached (429). Try again later. slow down");
  });

  it('says what went wrong when the provider refuses or cannot be reached', async () => {
    const h = await start([new Response('{"error":"bad key sk-test"}', { status: 401 })]);
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Hi');
    expect(h.said()).toBe('The provider answered 401. {"error":"bad key (key)"}');
    h.updates.length = 0;
    await h.prompt(sessionId, 'Hi');
    expect(h.said()).toBe('The provider could not be reached.');
  });

  it('stops a running command', async () => {
    const h = await start([stream(call('bash', { command: 'echo started; sleep 30' })), says('never')]);
    const { sessionId } = await h.open();
    const turn = h.prompt(sessionId, 'Wait');
    await expect.poll(() => h.updates.some((u) => u.status === 'in_progress')).toBe(true);
    const at = Date.now();
    h.acp.notify('session/cancel', { sessionId });
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(Date.now() - at).toBeLessThan(2000);
    expect(h.items()[0]).toMatchObject({ status: 'failed', output: 'started\nStopped.' });
    expect(h.requests).toHaveLength(1);
  });

  it('stops in the middle of an answer, and while waiting for leave', async () => {
    const hanging = (init: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: 'Thin' } }] })}\n\n`,
              ),
            );
            init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          },
        }),
      );
    const h = await start(
      [hanging, stream(call('write', { path: 'a.txt', content: 'a' }))],
      (_request, withdrawn) =>
        new Promise((resolve) => withdrawn.addEventListener('abort', () => resolve(null))),
    );
    const { sessionId } = await h.open();
    let turn = h.prompt(sessionId, 'Think');
    await expect.poll(() => h.said()).toBe('Thin');
    h.acp.notify('session/cancel', { sessionId });
    expect(await turn).toEqual({ stopReason: 'cancelled' });

    turn = h.prompt(sessionId, 'Write');
    await expect.poll(() => h.updates.some((u) => u.sessionUpdate === 'tool_call')).toBe(true);
    h.acp.notify('session/cancel', { sessionId });
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(existsSync(join(h.work, 'a.txt'))).toBe(false);
  });

  it('resumes a conversation in a new process', async () => {
    const first = await start([stream(call('read', { path: 'a.txt' })), says('It says a.')]);
    writeFileSync(join(first.work, 'a.txt'), 'a');
    const { sessionId } = await first.open();
    await first.prompt(sessionId, 'Read a.txt');

    const second = await start([says('Yes.')], allow, first.home, first.work);
    await second.open(sessionId);
    await second.prompt(sessionId, 'Sure?');
    expect(second.sent(0).map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ]);
    const gone = second.open('00000000-0000-4000-8000-000000000000');
    await expect(gone).rejects.toBeInstanceOf(AcpError);
    await expect(second.open('../../etc/passwd')).rejects.toBeInstanceOf(AcpError);
  });

  it('takes the modes the server sets and refuses a model it was not given', async () => {
    const h = await start([]);
    const { sessionId } = await h.open();
    expect(await h.acp.call('session/set_mode', { sessionId, modeId: 'bypassPermissions' })).toEqual({});
    const other = h.acp.call('session/set_config_option', {
      sessionId,
      configId: 'model',
      value: 'openrouter/gpt',
    });
    await expect(other).rejects.toBeInstanceOf(AcpError);
    await expect(h.acp.call('session/unknown', {})).rejects.toMatchObject({ code: -32601 });
  });
});

describe('harness, when things go wrong', () => {
  it('answers a call whose arguments a tool refuses, and one named like a built-in', async () => {
    const h = await start([
      stream(call('bash', {}, 'c1', 0), call('constructor', {}, 'c2', 1)),
      says('Sorry.'),
    ]);
    const { sessionId } = await h.open();
    expect(await h.prompt(sessionId, 'Go')).toEqual({ stopReason: 'end_turn' });
    expect(
      h
        .sent(1)
        .slice(3)
        .map((m) => m.content),
    ).toEqual(['`command` must be text.', 'There is no tool named constructor.']);
  });

  it('keeps apart two calls that the provider gave one id', async () => {
    const h = await start([
      stream(call('glob', { pattern: '*' })),
      stream(call('glob', { pattern: '*.md' })),
      says('Nothing.'),
    ]);
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Look');
    expect(h.items().map((item) => item.kind === 'tool' && item.title)).toEqual([
      'Find *',
      'Find *.md',
      false,
    ]);
  });

  it('shows a refusal, and says so when the model gives nothing', async () => {
    const h = await start([
      stream({ choices: [{ delta: { refusal: 'I cannot help with that.' } }] }),
      stream(),
    ]);
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Hi');
    expect(h.said()).toBe('I cannot help with that.');
    h.updates.length = 0;
    await h.prompt(sessionId, 'Hi');
    expect(h.said()).toBe('The model gave no answer.');
  });

  it('tells the model which skills it has, and loads one when it asks', async () => {
    const home = tmp();
    const skill = join(home, '.frennn', 'skills', 'report');
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: report\ndescription: >\n  Ends a run by saying\n  what it found.\n---\n\n# Report\n\nEnd with REPORT.\n',
    );
    writeFileSync(join(skill, 'more.md'), 'More.');
    writeFileSync(join(home, 'secret.txt'), 'secret');
    // A folder without a SKILL.md is not a skill.
    mkdirSync(join(home, '.frennn', 'skills', 'empty'));
    const asked: unknown[] = [];
    const h = await start(
      [
        stream(
          call('skill', { name: 'report' }, 'c1', 0),
          call('skill', { name: 'report', file: 'more.md' }, 'c2', 1),
          call('skill', { name: 'report', file: '../../../secret.txt' }, 'c3', 2),
          call('skill', { name: 'empty' }, 'c4', 3),
        ),
        says('Done.'),
      ],
      (request) => {
        asked.push(request);
        return 'allow';
      },
      home,
    );
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Finish with the report skill.');
    expect(h.sent(0)[0]?.content).toMatch(
      /load it with the skill tool.*\n- report: Ends a run by saying what it found\.$/,
    );
    expect(h.tools(0)).toContain('skill');
    expect(
      h
        .sent(1)
        .slice(3)
        .map((m) => m.content),
    ).toEqual([
      `This skill's folder is ${skill}.\n\n# Report\n\nEnd with REPORT.`,
      'More.',
      '../../../secret.txt is outside the workspace.',
      'There is no skill named empty.',
    ]);
    // Reading a skill changes nothing, so nobody is asked.
    expect(asked).toEqual([]);

    // Without skills there is nothing to say about them, and no tool for them.
    const none = await start([says('Hi.')]);
    await none.prompt((await none.open()).sessionId, 'Hi');
    expect(none.sent(0)[0]?.content).not.toContain('skill');
    expect(none.tools(0)).not.toContain('skill');
  });

  it('says when an answer was cut off, and runs no call from it', async () => {
    const h = await start([
      stream({ choices: [{ delta: { content: 'I will' } }] }, call('write', '{"path":"a.txt","cont'), {
        choices: [{ delta: {}, finish_reason: 'length' }],
      }),
    ]);
    const { sessionId } = await h.open();
    expect(await h.prompt(sessionId, 'Write')).toEqual({ stopReason: 'end_turn' });
    expect(h.said()).toBe("I will\n\n(Cut off at the model's length limit.)");
    expect(h.items()).toHaveLength(1);
  });

  it('answers a call whose arguments cannot even be shown, and skips a half-written line on resume', async () => {
    const first = await start([stream(call('read', { path: { toString: 42 } })), says('Sorry.')]);
    const { sessionId } = await first.open();
    expect(await first.prompt(sessionId, 'Read')).toEqual({ stopReason: 'end_turn' });
    expect(first.sent(1)[3]?.content).toBe('`path` must be text.');

    appendFileSync(join(first.home, '.frennn/sessions', `${sessionId}.jsonl`), '{"role":"assist');
    const second = await start([says('Yes.')], allow, first.home, first.work);
    await second.open(sessionId);
    await second.prompt(sessionId, 'Still there?');
    expect(second.sent(0).map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ]);
  });

  it('never shows the key, also when the provider quotes it in a stream', async () => {
    const h = await start([stream({ error: { message: 'No such key: sk-test' } })]);
    const { sessionId } = await h.open();
    await h.prompt(sessionId, 'Hi');
    expect(h.said()).toBe('The provider stopped: No such key: (key)');
  });

  it('stops while it waits for the provider to allow more requests', async () => {
    const limited = new Response('', { status: 429, headers: { 'retry-after': '30' } });
    const h = await start([limited], allow, tmp(), tmp(), () => new Promise(() => {}));
    const { sessionId } = await h.open();
    const turn = h.prompt(sessionId, 'Hi');
    await expect.poll(() => h.requests.length).toBe(1);
    h.acp.notify('session/cancel', { sessionId });
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(h.requests).toHaveLength(1);
  });

  it('resumes a conversation whose sandbox stopped in the middle of a call', async () => {
    const first = await start(
      [
        stream(
          call('write', { path: 'a.txt', content: 'a' }, 'c1', 0),
          call('read', { path: 'a.txt' }, 'c2', 1),
        ),
      ],
      () => new Promise(() => {}),
    );
    const { sessionId } = await first.open();
    void first.prompt(sessionId, 'Write');
    await expect.poll(() => first.updates.some((u) => u.sessionUpdate === 'tool_call')).toBe(true);

    const second = await start([says('Where were we?')], allow, first.home, first.work);
    await second.open(sessionId);
    await second.prompt(sessionId, 'Go on');
    expect(second.sent(0).slice(2)).toEqual([
      expect.objectContaining({ role: 'assistant' }),
      { role: 'tool', tool_call_id: 'c1', content: 'Interrupted before it finished.' },
      { role: 'tool', tool_call_id: 'c2', content: 'Interrupted before it finished.' },
      { role: 'user', content: 'Go on' },
    ]);
    expect(existsSync(join(second.work, 'a.txt'))).toBe(false);
  });
});

describe('harness tools', () => {
  const context = (root: string) => ({ root, signal: new AbortController().signal });

  it('writes nothing once the turn was stopped', async () => {
    const root = tmp();
    writeFileSync(join(root, 'a.txt'), 'a');
    const stopped = { root, signal: AbortSignal.abort() };
    await expect(
      (TOOLS.write as (typeof TOOLS)[string]).run({ path: 'b.txt', content: 'b' }, stopped),
    ).rejects.toThrow();
    await expect(
      (TOOLS.edit as (typeof TOOLS)[string]).run({ path: 'a.txt', old: 'a', new: 'b' }, stopped),
    ).rejects.toThrow();
    expect(existsSync(join(root, 'b.txt'))).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a');
  });
  const run = (name: string, args: Record<string, unknown>, root: string) =>
    (TOOLS[name] as (typeof TOOLS)[string]).run(args, context(root));

  it('keeps every path inside the workspace', async () => {
    const root = tmp();
    const outside = tmp();
    symlinkSync(outside, join(root, 'out'));
    symlinkSync(join(outside, 'missing.txt'), join(root, 'dangling'));
    expect(await locate(root, 'a/b.txt')).toBe(join(root, 'a/b.txt'));
    expect(await locate(root, '.')).toBe(root);
    for (const path of ['../x', '/etc/passwd', 'out/x.txt', 'dangling', `${root}-other/x`]) {
      await expect(locate(root, path)).rejects.toThrow('outside the workspace');
    }
    await expect(run('write', { path: 'dangling', content: 'x' }, root)).rejects.toThrow('outside');
    expect(existsSync(join(outside, 'missing.txt'))).toBe(false);
    await expect(run('glob', { pattern: '../*' }, root)).rejects.toThrow('inside the workspace');
    writeFileSync(join(outside, 'secret.txt'), '');
    writeFileSync(join(root, 'mine.txt'), '');
    expect(await run('glob', { pattern: 'out/*' }, root)).toEqual({ output: 'No files match.' });
    expect(await run('glob', { pattern: '{..,.}/*.txt' }, root)).toEqual({ output: 'mine.txt' });
  });

  it('edits only text that appears exactly once', async () => {
    const root = tmp();
    writeFileSync(join(root, 'a.txt'), 'one two two');
    await expect(run('edit', { path: 'a.txt', old: 'two', new: 'x' }, root)).rejects.toThrow(
      'appears more than once',
    );
    await expect(run('edit', { path: 'a.txt', old: 'six', new: 'x' }, root)).rejects.toThrow(
      'is not in a.txt',
    );
    writeFileSync(join(root, 'b.txt'), 'aaa');
    await expect(run('edit', { path: 'b.txt', old: 'aa', new: 'x' }, root)).rejects.toThrow(
      'appears more than once',
    );
    const result = await run('edit', { path: 'a.txt', old: 'one', new: '$& $1' }, root);
    expect(result.diff).toMatchObject({ oldText: 'one two two', newText: '$& $1 two two' });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('$& $1 two two');
  });

  it('reads a part of a file and says how much is left', async () => {
    const root = tmp();
    writeFileSync(join(root, 'a.txt'), 'l1\nl2\nl3\nl4');
    expect(await run('read', { path: 'a.txt', offset: 2, limit: 2 }, root)).toEqual({
      output: 'l2\nl3\n… (1 more lines)',
    });
    expect(await run('read', { path: 'a.txt' }, root)).toEqual({ output: 'l1\nl2\nl3\nl4' });
    writeFileSync(join(root, 'big.log'), Buffer.alloc(10 * 2 ** 20 + 1));
    for (const [tool, args] of [
      ['read', {}],
      ['write', { content: 'x' }],
      ['edit', { old: 'a', new: 'b' }],
    ] as const) {
      await expect(run(tool, { path: 'big.log', ...args }, root)).rejects.toThrow('over 10 MB');
    }
  });

  it('runs a command, with its exit code and a time limit', async () => {
    const root = tmp();
    expect(await run('bash', { command: 'pwd; echo err >&2' }, root)).toEqual({
      output: `${root}\nerr`,
      failed: false,
    });
    expect(await run('bash', { command: 'exit 3' }, root)).toEqual({ output: 'Exit code 3.', failed: true });
    for (const command of ['sleep 30', 'sleep 30 &']) {
      expect(await run('bash', { command, timeout: 0.2 }, root)).toEqual({
        output: 'Stopped after 0.2 seconds.',
        failed: true,
      });
    }
  });

  it('finds every skill but one too large to load, and names the folder of a long one first', async () => {
    const folder = tmp();
    const add = (name: string, body: string) => {
      mkdirSync(join(folder, name));
      writeFileSync(join(folder, name, 'SKILL.md'), `---\ndescription: ${name}\n---\n${body}`);
    };
    // frencrew's own `report` sorts after these, and is found all the same.
    for (let i = 0; i < 60; i++) add(`a${String(i).padStart(2, '0')}`, 'Short.');
    add('huge', 'x'.repeat(11 * 2 ** 20));
    add('report', 'y'.repeat(40_000));
    const skills = await findSkills(folder);
    expect(skills.map((s) => s.name)).toEqual([...skills.slice(0, 60).map((s) => s.name), 'report']);
    expect(skills).toHaveLength(61);

    const skill = TOOLS.skill as (typeof TOOLS)[string];
    const { output } = await skill.run({ name: 'report' }, { ...context(folder), skills });
    expect(output.startsWith(`This skill's folder is ${skills[60]?.path}.\n\nyyy`)).toBe(true);
    expect(output.endsWith('… (cut)')).toBe(true);
  });

  it('finds files by name, without what git and npm keep', async () => {
    const root = tmp();
    for (const path of ['b.ts', 'a.ts', 'c.md']) writeFileSync(join(root, path), '');
    await run('write', { path: 'node_modules/x/d.ts', content: '' }, root);
    await run('write', { path: 'src/e.ts', content: '' }, root);
    expect(await run('glob', { pattern: '**/*.ts' }, root)).toEqual({ output: 'a.ts\nb.ts\nsrc/e.ts' });
    expect(await run('glob', { pattern: '*.rs' }, root)).toEqual({ output: 'No files match.' });
    expect(await run('glob', { pattern: '**/*' }, root)).toEqual({ output: 'a.ts\nb.ts\nc.md\nsrc/e.ts' });
  });

  const ripgrep = (() => {
    try {
      execFileSync('rg', ['--version']);
      return true;
    } catch {
      return false;
    }
  })();
  it.skipIf(!ripgrep)('searches file contents', async () => {
    const root = tmp();
    writeFileSync(join(root, 'a.ts'), 'const one = 1;\nconst two = 2;\n');
    writeFileSync(join(root, 'b.md'), 'one\n');
    expect(await run('grep', { pattern: 'one', glob: '*.ts' }, root)).toEqual({
      output: 'a.ts:1:const one = 1;',
    });
    expect(await run('grep', { pattern: 'nine' }, root)).toEqual({ output: 'No matches.' });
    expect(await run('grep', { pattern: '(' }, root)).toMatchObject({ failed: true });
  });
});
