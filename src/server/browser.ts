type Input = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const named = (verb: string, what: unknown) => `${verb} ${text(what) || 'an element'}`;

// The browser tool a call is of, from the title its CLI gives it. Claude writes
// `mcp__browser__browser_click`, and Codex puts other marks between the same names.
export const browserTool = (title: string) =>
  /(?:^|[^a-z])browser[^a-z]+browser_([a-z_]+)$/.exec(title.trim())?.[1];

// A browser step in words. It is also what the user is asked to allow, so what it would send or
// run is in it.
export function browserStep(tool: string, given: unknown): string {
  const outer = (given && typeof given === 'object' ? given : {}) as Input;
  // Codex puts what the tool was given inside what it says of the call.
  const input = (outer.arguments && typeof outer.arguments === 'object' ? outer.arguments : outer) as Input;
  switch (tool) {
    case 'navigate':
      return `Open ${text(input.url) || 'a page'}`;
    case 'navigate_back':
      return 'Go back';
    case 'take_screenshot':
      return 'Take a screenshot';
    case 'snapshot':
      return 'Read the page';
    case 'console_messages':
      return 'Read the console';
    case 'network_requests':
    case 'network_request':
      return 'Read the network log';
    case 'click':
      return named('Click', input.element ?? input.target);
    case 'hover':
      return named('Point at', input.element ?? input.target);
    case 'type':
      return `Type "${text(input.text)}" in ${text(input.element ?? input.target) || 'a field'}`;
    case 'press_key':
      return `Press ${text(input.key) || 'a key'}`;
    case 'wait_for':
      return 'Wait for the page';
    case 'close':
      return 'Close the page';
    case 'resize':
      return `Resize to ${input.width} × ${input.height}`;
    case 'evaluate':
    case 'run_code_unsafe':
      return `Run a script: ${text(input.function ?? input.code)}`;
    default: {
      const words = tool.replaceAll('_', ' ');
      const rest = Object.keys(input).length ? `: ${JSON.stringify(input)}` : '';
      return `${words.charAt(0).toUpperCase()}${words.slice(1)}${rest}`;
    }
  }
}
