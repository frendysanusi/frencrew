import type { Thread } from '../shared/types.ts';

const COLUMNS = [
  ['needs_you', 'Needs you'],
  ['working', 'Working'],
  ['done', 'Done'],
  ['failed', 'Failed'],
] as const;

// The board's columns, in order, each in the order the threads came. `filter`: 'all', 'assistant'
// for the conversations of no project, or a project's id. Failed is there only when one failed.
export const boardColumns = (threads: Thread[], filter: string) => {
  const shown = threads.filter(
    (t) => filter === 'all' || (filter === 'assistant' ? !t.projectId : t.projectId === filter),
  );
  return COLUMNS.map(([status, label]) => ({
    status,
    label,
    threads: shown.filter((t) => t.status === status),
  })).filter((column) => column.status !== 'failed' || column.threads.length > 0);
};
