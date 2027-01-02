import { describe, expect, it } from 'vitest';
import { claudeLimits, codexLimits } from '../src/server/limits.ts';

// What the real adapters answered on 2027-01-01, with a made-up account in Codex's.
const CLAUDE = `## Usage

> Claude team subscription usage

### Limits

**5-hour limit** — **2%** · Resets Jan 1, 1:30 PM UTC

\`█░░░░░░░░░░░░░░░░░░░\`

**Weekly · all models** — **8%** · Resets Jan 5, 1:00 AM UTC

\`██░░░░░░░░░░░░░░░░░░\`

**Weekly · Fable** — **16%** · Resets Jan 5, 1:00 AM UTC

\`███░░░░░░░░░░░░░░░░░\`

---

### This session

**Context** — **40%**
`;
const CODEX = `**Model:** gpt-6-luna[medium]
**Directory:** /workspace
**Approval:** on-request
**Sandbox:** workspace-write
**Account:** ChatGPT free (person@example.com)
**Session:** \`01a2d077-3d1c-7281-a346-1787319d6cc3\`

**Token usage:** data not available yet
**Context window:** data not available yet
**codex 1d limit:** 100% left (resets 08:56 on Jan 2)`;
const NOW = Date.UTC(2027, 0, 1, 9, 0);

describe('claudeLimits', () => {
  it("reads the plan's limits and leaves the session's numbers", () => {
    expect(claudeLimits(CLAUDE, NOW)).toEqual([
      { label: '5-hour limit', used: 2, resetsAt: Date.UTC(2027, 0, 1, 13, 30) },
      { label: 'Weekly · all models', used: 8, resetsAt: Date.UTC(2027, 0, 5, 1, 0) },
      { label: 'Weekly · Fable', used: 16, resetsAt: Date.UTC(2027, 0, 5, 1, 0) },
    ]);
  });

  it('reads a limit with no reset, or one it cannot read, as having none', () => {
    const text = '**5-hour limit** — **0%**\n**Weekly** — **50%** · Resets soon\n';
    expect(claudeLimits(text, NOW)).toEqual([
      { label: '5-hour limit', used: 0, resetsAt: null },
      { label: 'Weekly', used: 50, resetsAt: null },
    ]);
  });

  it('puts a reset after the new year in the next year, and noon and midnight where they are', () => {
    const text =
      '**Weekly** — **99%** · Resets Jan 2, 12:05 AM UTC\n**Day** — **1%** · Resets Dec 31, 12:00 PM UTC';
    expect(claudeLimits(text, Date.UTC(2026, 11, 31, 9, 0)).map((l) => l.resetsAt)).toEqual([
      Date.UTC(2027, 0, 2, 0, 5),
      Date.UTC(2026, 11, 31, 12, 0),
    ]);
    // A reset that passed a moment ago is still this year's.
    expect(claudeLimits(text, Date.UTC(2026, 11, 31, 12, 1))[1]?.resetsAt).toBe(
      Date.UTC(2026, 11, 31, 12, 0),
    );
  });

  it('takes the escapes out of a label', () => {
    const [limit] = claudeLimits('**Weekly · my\\_model \\[1m\\] \\*new\\*** — **7%**', NOW);
    expect(limit?.label).toBe('Weekly · my_model [1m] *new*');
  });

  it('finds no limits in other text', () => {
    expect(claudeLimits('', NOW)).toEqual([]);
    expect(claudeLimits('You are not signed in.\n**Note** — see the docs', NOW)).toEqual([]);
    expect(claudeLimits(CODEX, NOW)).toEqual([]);
  });
});

describe('codexLimits', () => {
  it('reads the limit lines only, as how much is used', () => {
    const limits = codexLimits(CODEX, NOW);
    expect(limits).toEqual([{ label: '1d limit', used: 0, resetsAt: Date.UTC(2027, 0, 2, 8, 56) }]);
    expect(JSON.stringify(limits)).not.toMatch(/person|example|@/);
  });

  it('reads a reset without a date as today, and every kind of window', () => {
    const text = [
      '**codex 5h limit:** 75% left (resets 23:10)  ',
      '**codex Weekly limit:** 40% left (resets 00:00 on Jan 3)  ',
      '**gpt-6-mini 30m limit:** 10% left  ',
      '**codex Limit:** 5% left (resets 07:00 on Feb 30th)  ',
    ].join('\n');
    expect(codexLimits(text, Date.UTC(2026, 11, 31, 22, 0))).toEqual([
      { label: '5h limit', used: 25, resetsAt: Date.UTC(2026, 11, 31, 23, 10) },
      { label: 'Weekly limit', used: 60, resetsAt: Date.UTC(2027, 0, 3, 0, 0) },
      { label: 'gpt-6-mini 30m limit', used: 90, resetsAt: null },
      { label: 'Limit', used: 95, resetsAt: null },
    ]);
  });

  it('takes a spend limit without its reset, and leaves credits and unknown limits out', () => {
    const text = [
      '**Account:** ChatGPT free (person@example.com)  ',
      '**Limits:** data not available yet  ',
      '**codex Credits:** unlimited  ',
      '**codex Credits:** 12 credits  ',
      '**codex individual spend limit:** 40% left (12 of 20 credits used; resets Jan 5)  ',
      '**Context window:** 80% left (50K used / 258K)  ',
      '**person@example.com limit:** 80% left  ',
    ].join('\n');
    expect(codexLimits(text, NOW)).toEqual([{ label: 'individual spend limit', used: 60, resetsAt: null }]);
    expect(codexLimits('', NOW)).toEqual([]);
    expect(codexLimits(CLAUDE, NOW)).toEqual([]);
  });
});
