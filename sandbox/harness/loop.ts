import { randomUUID } from 'node:crypto';
import {
  type Asking,
  complete,
  type Message,
  type Provider,
  ProviderError,
  type ToolCall,
} from './provider.ts';
import { type Result, type Skill, TOOLS } from './tools.ts';

// simplification: a conversation longer than the model's window fails at the provider. Compact it
// here when that starts to happen.
const MAX_STEPS = 50;
const SPECS = Object.entries(TOOLS).map(([name, { description, parameters }]) => ({
  type: 'function',
  function: { name, description, parameters },
}));

export type StopReason = 'end_turn' | 'cancelled' | 'max_turn_requests';
export type Turn = Pick<Asking, 'fetch' | 'wait'> & {
  provider: Provider;
  model: string;
  // The conversation so far, ending with the user's new message. `save` adds to it.
  messages: Message[];
  root: string;
  // The skills this conversation was given.
  skills: Skill[];
  signal: AbortSignal;
  save: (message: Message) => void;
  // Sends one ACP `session/update`.
  update: (update: Record<string, unknown>) => void;
  // Asks the user's leave for a tool call.
  permit: (call: { id: string; tool: string; title: string }) => Promise<boolean>;
};

const system = ({ root, skills }: Turn): Message => ({
  role: 'system',
  content: `You are a coding agent working in the folder ${root}. Use the tools to read, search and change files and to run commands, and do not guess at what a file holds. Paths are relative to that folder. Keep answers short. When the work is done, say what you changed.${
    skills.length
      ? `\n\nSkills are instructions for a kind of task. When a task fits one, or the user names one, load it with the skill tool first and follow it:\n${skills.map((s) => `- ${s.name}: ${s.description}`).join('\n')}`
      : ''
  }`,
});

async function run(call: ToolCall, turn: Turn): Promise<Result> {
  const { name } = call.function;
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  // Providers number their calls from the start in each answer, and the conversation needs each apart.
  const id = randomUUID();
  let args: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(call.function.arguments || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      args = parsed as Record<string, unknown>;
  } catch {
    // Said to the model below, which then sends the call again.
  }
  let title = name || 'Tool';
  try {
    if (tool && args) title = tool.title(args);
  } catch {
    // Arguments that cannot even be shown. The tool refuses them below.
  }
  turn.update({
    sessionUpdate: 'tool_call',
    toolCallId: id,
    title,
    kind: tool?.kind ?? 'other',
    status: 'pending',
    rawInput: args ?? {},
  });
  let result: Result;
  if (!tool) result = { output: `There is no tool named ${name}.`, failed: true };
  else if (!args)
    result = { output: 'The arguments were not a JSON object. Send the call again.', failed: true };
  else if (tool.asks && !(await turn.permit({ id, tool: name, title }))) {
    result = { output: 'The user did not allow this.', failed: true };
  } else {
    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress' });
    try {
      result = await tool.run(args, turn);
    } catch (error) {
      result = { output: (error as Error).message, failed: true };
    }
  }
  turn.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: id,
    status: result.failed ? 'failed' : 'completed',
    rawOutput: result.output,
    ...(result.diff && { content: [{ type: 'diff', ...result.diff }] }),
  });
  return result;
}

// One turn: the model answers, its tool calls run, and it answers again, until it has no more calls.
// `failed`: the provider refused or could not be reached, which the conversation was told.
export async function runTurn(turn: Turn): Promise<StopReason | 'failed'> {
  const { signal } = turn;
  const say = (text: string) =>
    turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const specs = turn.skills.length ? SPECS : SPECS.filter((spec) => spec.function.name !== 'skill');
  for (let step = 0; step < MAX_STEPS; step++) {
    let answer: Awaited<ReturnType<typeof complete>>;
    try {
      answer = await complete(turn.provider, turn.model, [system(turn), ...turn.messages], specs, {
        signal,
        onText: say,
        fetch: turn.fetch,
        wait: turn.wait,
      });
    } catch (error) {
      if (signal.aborted) return 'cancelled';
      // The error's own text is not shown: Node quotes the key in it when the key cannot be sent.
      const code = ((error as Error).cause as { code?: unknown } | undefined)?.code;
      say(
        error instanceof ProviderError
          ? error.message
          : `The provider could not be reached${typeof code === 'string' ? ` (${code})` : ''}.`,
      );
      return 'failed';
    }
    const calls = answer.toolCalls;
    turn.save({ role: 'assistant', content: answer.content, ...(calls.length && { tool_calls: calls }) });
    if (!calls.length) {
      if (!answer.content) say('The model gave no answer.');
      return 'end_turn';
    }
    // Every call gets an answer, even after Stop: providers refuse a conversation with one missing.
    for (const call of calls) {
      const result = signal.aborted ? { output: 'Stopped.' } : await run(call, turn);
      turn.save({ role: 'tool', tool_call_id: call.id, content: result.output });
    }
    if (signal.aborted) return 'cancelled';
  }
  say(`Stopped after ${MAX_STEPS} steps. Send a message to continue.`);
  return 'max_turn_requests';
}
