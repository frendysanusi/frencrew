import { describe, expect, it } from 'vitest';
import { browserStep, browserTool } from '../src/server/browser.ts';
import { newTurn, translate } from '../src/server/translate.ts';

describe('browser steps', () => {
  it('knows a browser tool by either CLI, and no other', () => {
    expect(browserTool('mcp__browser__browser_take_screenshot')).toBe('take_screenshot');
    expect(browserTool('mcp.browser.browser_click')).toBe('click');
    expect(browserTool('browser/browser_click')).toBe('click');
    for (const other of ['cat browser_click', 'mcp__files__read', 'open browser']) {
      expect(browserTool(other)).toBeUndefined();
    }
  });

  it('says what a step would send or run, as the user may be asked to allow it', () => {
    expect(browserStep('navigate', { url: 'http://localhost:3000' })).toBe('Open http://localhost:3000');
    expect(browserStep('navigate', { server: 'browser', arguments: { url: 'http://a' } })).toBe(
      'Open http://a',
    );
    expect(browserStep('type', { element: 'Email', text: 'me@a.b' })).toBe('Type "me@a.b" in Email');
    expect(browserStep('evaluate', { function: '() => 1' })).toBe('Run a script: () => 1');
    expect(browserStep('file_upload', { paths: ['/workspace/a'] })).toBe(
      'File upload: {"paths":["/workspace/a"]}',
    );
    expect(browserStep('click', undefined)).toBe('Click an element');
  });

  it('titles a card by its step, whichever update brings the input', () => {
    const turn = newTurn();
    const title = 'mcp__browser__browser_navigate';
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
});
