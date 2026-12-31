import type { EventType } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitProject } from '../emit.ts';
import { describeError } from '../log.ts';

/** After any of these a goal can be over: a task ended, the Manager fell silent, or a question was answered. */
const CAN_END_A_GOAL: ReadonlySet<EventType> = new Set(['task.state', 'turn.ended', 'question.answered', 'lead.wait']);

/** Notes each goal that has come to its end on its project, which is how the pages hear of it. Agents hear nothing. */
export const watchGoals = ({ store, clock, log }: Core): (() => void) => {
  let on = true;
  const look = (): void => {
    if (!on) return;
    try {
      store.tx(w => {
        const at = clock();
        for (const projectId of w.finishGoals()) emitProject(w, projectId, at);
      });
    } catch (error) {
      log('error', 'The goals could not be looked at', describeError(error));
    }
  };
  const unsubscribe = store.subscribe(events => {
    // Not at once: this runs inside the call that stored the change.
    if (events.some(({ type }) => CAN_END_A_GOAL.has(type))) setImmediate(look);
  });
  // One that ended just before the app stopped.
  look();
  return () => {
    on = false;
    unsubscribe();
  };
};
