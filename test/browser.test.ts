import { describe, expect, it } from 'vitest';
import { browserAsk, browserStep, browserTool } from '../src/server/browser.ts';
import { transcript } from '../src/server/shared.ts';
import { newTurn, translate } from '../src/server/translate.ts';
import type { Thread } from '../src/shared/types.ts';

describe('browser steps', () => {
  it('knows a browser tool, and takes no command for one', () => {
    expect(browserTool('browser: browser_take_screenshot')).toBe('take_screenshot');
    for (const other of ['cat browser/browser_click', 'rm x; browser: browser_click', 'mcp__files__read']) {
      expect(browserTool(other)).toBeUndefined();
    }
  });

  it('names a step in a few words, without what was typed or run', () => {
    expect(browserStep('navigate', { url: 'http://localhost:3000/a?token=s3cret#x' })).toBe(
      'Open http://localhost:3000/a',
    );
    expect(browserStep('type', { element: 'Password', text: 's3cret' })).toBe('Type in Password');
    expect(browserStep('fill_form', { fields: [{ name: 'Password', value: 's3cret' }] })).toBe('Fill form');
    expect(browserStep('evaluate', { function: 's3cret' })).toBe('Run a script on the page');
    expect(browserStep('click', undefined)).toBe('Click an element');
    const codex = {
      server: 'browser',
      tool: 'browser_navigate',
      arguments: { url: 'http://localhost:3000' },
    };
    expect(browserStep('navigate', codex)).toBe('Open http://localhost:3000');
  });

  it('asks to allow a step with all that it would do', () => {
    expect(browserAsk('click', { element: 'Save', target: 'e2' })).toBe('Click Save\ntarget: "e2"');
    const typed = browserAsk('type', { element: 'Chat', text: 'hi', submit: true });
    expect(typed).toContain('text: "hi"');
    expect(typed).toContain('submit: true');
    expect(browserAsk('navigate', { url: 'http://a/?q=1' })).toBe('Open http://a/\nurl: "http://a/?q=1"');
    // The file is what runs, whatever the code beside it says.
    const code = browserAsk('run_code_unsafe', { code: 'x', filename: 'run.js' });
    expect(code).toMatch(/^Run a script in the sandbox\n/);
    expect(code).toContain('filename: "run.js"');
    expect(browserAsk('take_screenshot', { filename: 'docs/a.png' })).toContain('filename: "docs/a.png"');
  });

  it('titles a card by its step, whichever update brings the input', () => {
    const turn = newTurn();
    const title = 'browser: browser_navigate';
    translate(turn, { sessionUpdate: 'tool_call', toolCallId: 't', title, kind: 'other', rawInput: {} });
    const rawInput = { url: 'http://localhost:5173' };
    translate(turn, { sessionUpdate: 'tool_call_update', toolCallId: 't', title, kind: 'other', rawInput });
    const [done] = translate(turn, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 't',
      status: 'completed',
    });
    expect(done).toMatchObject({
      item: { title: 'Open http://localhost:5173', tool: 'browser' },
      done: true,
    });
  });

  it("keeps what was typed out of the project's transcripts", () => {
    const thread = { id: 'a', title: 'x', harness: 'claude', updatedAt: 0 } as Thread;
    const title = browserAsk('type', { element: 'Password', text: 's3cret' });
    const text = transcript(thread, [
      { id: '1', kind: 'request', toolId: '2', title, answer: 'Allowed' },
      {
        id: '2',
        kind: 'tool',
        title: browserStep('type', { text: 's3cret' }),
        tool: 'browser',
        status: 'completed',
      },
    ]);
    expect(text).not.toContain('s3cret');
    expect(text).toContain('Type in');
  });
});
