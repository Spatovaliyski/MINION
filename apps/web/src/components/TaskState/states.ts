import { CircleAlert, CircleCheck, CircleDashed, CircleMinus, CirclePause, CircleSlash, CircleX, Eye, GitMerge, ListChecks, LoaderCircle, type LucideIcon } from 'lucide-react';
import type { ShownStatus } from 'utils/taskStatus';

/** Whose move it is, which is what the colour says: an agent's, MINION's, yours, nobody's, or it is finished or broken. */
export type StateTone = 'agent' | 'pipe' | 'you' | 'done' | 'broken' | 'nobody';

/** The one place that says how a state looks. The word is `task.status.<state>`. */
export const TASK_STATES: Record<ShownStatus, { icon: LucideIcon; tone: StateTone; spins?: true }> = {
  working: { icon: LoaderCircle, tone: 'agent', spins: true },
  waiting: { icon: CircleDashed, tone: 'nobody' },
  backlog: { icon: CirclePause, tone: 'nobody' },
  checking: { icon: ListChecks, tone: 'pipe' },
  review: { icon: Eye, tone: 'pipe' },
  merging: { icon: GitMerge, tone: 'pipe' },
  needs_you: { icon: CircleAlert, tone: 'you' },
  done: { icon: CircleCheck, tone: 'done' },
  closed: { icon: CircleMinus, tone: 'nobody' },
  cancelled: { icon: CircleSlash, tone: 'nobody' },
  failed: { icon: CircleX, tone: 'broken' },
};
