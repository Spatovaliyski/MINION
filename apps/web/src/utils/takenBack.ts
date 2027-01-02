import type { Id, TaskView } from '@orc/contracts';

/** The task that takes this merged one back, or has done so. A cancelled one doesn't count: it can be tried again. */
export const takenBackBy = (tasks: readonly TaskView[], taskId: Id): TaskView | undefined => tasks.find(({ takesBack, state }) => takesBack === taskId && state !== 'cancelled');
