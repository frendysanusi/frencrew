import type { Limit } from '../shared/types.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = 24 * 60 * 60_000;

// Both CLIs write a reset without its year, in the sandbox's clock, which is UTC. A reset is
// ahead of `now`, so a date that has passed this year is next year's.
function resetAt(now: number, month: string, day: number, hour: number, minute: number) {
  if (!MONTHS.includes(month)) return null;
  const at = (year: number) => Date.UTC(year, MONTHS.indexOf(month), day, hour, minute);
  const year = new Date(now).getUTCFullYear();
  return at(year) < now - DAY ? at(year + 1) : at(year);
}

const percent = (text: string) => Math.min(100, Math.max(0, Number(text)));

// The plan's limits in Claude's answer to `/usage`: `**5-hour limit** — **2%** · Resets Jan 1, 1:30 PM UTC`.
// The percentage is how much is used. Whatever follows the first rule is about the session.
export function claudeLimits(text: string, now: number): Limit[] {
  const [plan = ''] = text.split(/^---\s*$/m);
  return plan.split('\n').flatMap((line) => {
    const [, label, used, reset] =
      /^\*\*(.+)\*\* — \*\*(\d+(?:\.\d+)?)%\*\*(?: · Resets (.+))?$/.exec(line.trim()) ?? [];
    if (!label || !used) return [];
    const [, month, day, hour, minute, half] =
      /^([A-Z][a-z]{2}) (\d{1,2}),?\s+(\d{1,2}):(\d{2})\s*([AP])M\s+(?:UTC|GMT)$/.exec(reset ?? '') ?? [];
    return [
      {
        // The adapter escapes what Markdown would read as markup.
        label: label.replace(/\\([\\`*_[\]<>|])/g, '$1'),
        used: percent(used),
        resetsAt: month
          ? resetAt(now, month, Number(day), (Number(hour) % 12) + (half === 'P' ? 12 : 0), Number(minute))
          : null,
      },
    ];
  });
}

// The plan's limits in Codex's answer to `/status`: `**codex 1d limit:** 100% left (resets 08:56 on Jan 2)`.
// The percentage is how much is left, and a reset without a date is today. Only these lines are
// read: the answer also holds the account's email. A spend limit is one of them, without its reset,
// which has no time of day.
export function codexLimits(text: string, now: number): Limit[] {
  return text.split('\n').flatMap((line) => {
    const [, label, left, rest] =
      /^\*\*([^*@]*\blimit):\*\* (\d+(?:\.\d+)?)% left(.*)$/i.exec(line.trim()) ?? [];
    if (!label || !left) return [];
    const [, hour, minute, month, day] =
      /^ \(resets (\d{1,2}):(\d{2})(?: on ([A-Z][a-z]{2}) (\d{1,2}))?\)$/.exec(rest ?? '') ?? [];
    const today = new Date(now);
    return [
      {
        label: label.replace(/^codex /i, ''),
        used: 100 - percent(left),
        resetsAt: !hour
          ? null
          : month
            ? resetAt(now, month, Number(day), Number(hour), Number(minute))
            : Date.UTC(
                today.getUTCFullYear(),
                today.getUTCMonth(),
                today.getUTCDate(),
                Number(hour),
                Number(minute),
              ),
      },
    ];
  });
}
