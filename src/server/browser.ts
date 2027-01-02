type Input = Record<string, unknown>;

// The browser tool a call is of, by the title both CLIs' adapters give it, which must be all there is:
// a shell command may have such a name somewhere in it.
export const browserTool = (title: string) => /^browser: browser_([a-z_]+)$/.exec(title)?.[1];

const text = (value: unknown) => (typeof value === 'string' ? value : '');
// Without what follows the path, which may hold a token.
const place = (url: unknown) => text(url).replace(/[?#].*$/s, '');
const object = (given: unknown) => (given && typeof given === 'object' ? given : {}) as Input;
// What the tool was given. Codex puts it inside what it says of the call.
const input = (given: unknown) => {
  const call = object(given);
  return call.server === 'browser' ? object(call.arguments) : call;
};

// A browser step in a few words, for its card. Without what was typed or run, as other
// conversations of the project read these.
export function browserStep(tool: string, given: unknown): string {
  const { url, element, key } = input(given);
  switch (tool) {
    case 'navigate':
      return `Open ${place(url) || 'a page'}`;
    case 'navigate_back':
      return 'Go back';
    case 'snapshot':
      return 'Read the page';
    case 'console_messages':
      return 'Read the console';
    case 'network_requests':
    case 'network_request':
      return 'Read the network log';
    case 'click':
      return `Click ${text(element) || 'an element'}`;
    case 'hover':
      return `Point at ${text(element) || 'an element'}`;
    case 'type':
      return `Type in ${text(element) || 'a field'}`;
    case 'press_key':
      return text(key).length > 1 ? `Press ${text(key)}` : 'Press a key';
    case 'evaluate':
      return 'Run a script on the page';
    // By the browser's driver, which runs beside the agent and can do what the agent can.
    case 'run_code_unsafe':
      return 'Run a script in the sandbox';
    default: {
      const words = tool.replaceAll('_', ' ');
      return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
    }
  }
}

// The same step as the user is asked to allow it: with everything it was given that the few words
// leave out.
export function browserAsk(tool: string, given: unknown): string {
  const step = browserStep(tool, given);
  const rest = Object.entries(input(given))
    .filter(([, value]) => !(typeof value === 'string' && step.endsWith(` ${value}`)))
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return [step, ...rest].join('\n');
}
