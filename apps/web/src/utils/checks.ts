import type { GateRunView, TaskView } from '@orc/contracts';
import { isOver } from './taskStatus';

/** How the checks of a task's newest commit ended. Null while one runs, before there are any, and once nobody needs to know. */
export const checksOf = (task: Pick<TaskView, 'id' | 'state' | 'headSha'>, gateRuns: readonly GateRunView[]): 'passed' | 'failed' | null => {
  if (isOver(task)) return null;
  // Of a check that ran again only the last time counts.
  const latest = new Map<string, GateRunView>();
  for (const run of gateRuns) {
    if (run.taskId !== task.id || run.phase !== 'verify' || run.sha !== task.headSha) continue;
    const other = latest.get(run.gate);
    if (!other || run.startedAt >= other.startedAt) latest.set(run.gate, run);
  }
  const statuses = [...latest.values()].map(({ status }) => status);
  if (statuses.some(status => status === 'failed' || status === 'timeout')) return 'failed';
  return statuses.length > 0 && statuses.every(status => status === 'passed') && task.state !== 'verifying' ? 'passed' : null;
};
