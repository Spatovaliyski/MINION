import { saysChecksFailed, type TaskView } from '@orc/contracts';
import type { TFunction } from 'i18next';
import type { ShownStatus } from './taskStatus';

/** What an agent puts right in work that came back to it. */
export type Fixing = 'conflict' | 'checks' | 'review';

type Task = Pick<TaskView, 'state' | 'headSha' | 'lastError' | 'conflict' | 'correctivePasses'>;

/** Null for work that did not come back, or that is handed in again. */
export const fixingOf = ({ state, headSha, lastError, conflict, correctivePasses }: Task): Fixing | null => {
  if ((state !== 'ready' && state !== 'running') || lastError === null || headSha === null) return null;
  // A newer commit has the conflict behind it.
  if (conflict?.headSha === headSha) return 'conflict';
  if (saysChecksFailed(lastError)) return 'checks';
  return correctivePasses > 0 ? 'review' : null;
};

/** Says more closely than the word of the state what is being done. Undefined where that word is enough. */
export const stateLabel = (task: Task, status: ShownStatus, t: TFunction): string | undefined => {
  const fixing = status === 'working' || status === 'waiting' ? fixingOf(task) : null;
  return fixing ? t(`task.fixing.${fixing}`) : undefined;
};
