import { clockTime } from '@orc/core';
import { OrcError, type HoldRecord, type Id, type Ms, type SetbackKind, type TaskRecord, type Writer } from '@orc/contracts';
import { redact } from '../redact.ts';
import { openHold } from '../tasks/holds.ts';
import { emitTask, setWait } from '../tasks/steps.ts';
import { cut } from '../tasks/text.ts';
import type { Outcomes } from './outcomes.ts';

/** With so many, trying again is over and the owner is told. A hang costs the time limit of a gate each time, a move several rounds. */
export const MAX_SETBACKS: Readonly<Record<SetbackKind, number>> = { failed: 5, hung: 3, moved: 2 };
/** Until the next try. Together a few minutes, because nothing else merges meanwhile, see `isRetry`. The last one repeats. */
export const RETRY_MS: readonly Ms[] = [15_000, 30_000, 60_000, 120_000];
/** By then, whoever keeps moving the base branch may have finished. */
const MOVED_PAUSE_MS: Ms = 10 * 60_000;
const MAX_REASON = 3000;

/** Git or another program was in the way, so the same may work a moment later. */
export const mayPass = (error: unknown): boolean => error instanceof OrcError && (error.code === 'busy' || error.code === 'internal');

export interface Setbacks {
  /**
   * A check or merge has stopped although the work isn't to blame. The tasks stay where they are and say when it
   * is tried again. After too many, the owner has to look. `reason`: a sentence without its full stop. Those of one
   * merge are given together, so that they can go on together.
   */
  add(w: Writer, tasks: readonly TaskRecord[], kind: SetbackKind, reason: string, at: Ms, next?: string): void;
  /** Such a task is tried again soon and keeps its place until then. */
  isRetry(hold: HoldRecord): boolean;
  /** When the check of this task begins again. Null when it needn't wait. */
  retryAt(task: TaskRecord, now: Ms): Ms | null;
}

export const createSetbacks = (newId: () => Id, { unavailable }: Pick<Outcomes, 'unavailable'>, retryMs: readonly Ms[] = RETRY_MS): Setbacks => {
  const longest = Math.max(...retryMs);
  return {
    add: (w, tasks, kind, reason, at, next = 'The next try') => {
      const count = Math.max(...tasks.map(({ setbacks }) => setbacks[kind] ?? 0)) + 1;
      const pause = kind === 'moved' ? MOVED_PAUSE_MS : (retryMs[count - 1] ?? longest);
      const until = count < MAX_SETBACKS[kind] ? at + pause : null;
      const why = cut(redact(reason), MAX_REASON);
      const stopped = `${why}. This has happened ${count} times, so it is no longer tried again by itself. Nothing is lost`;
      for (const task of tasks) {
        const { id: taskId, projectId, state } = task;
        w.updateTask(taskId, { setbacks: { ...task.setbacks, [kind]: count } }, at);
        if (state === 'merging') {
          const text = until === null ? `${stopped}. Put right what is in the way, then choose "Try the merge again"` : `${why}. ${next} is at ${clockTime(until, at)}`;
          openHold(w, { id: newId(), projectId, taskId, questionId: null, kind: 'base_blocked', createdBy: 'system', reason: text, expiresAt: until, createdAt: at });
        } else if (until === null) {
          unavailable(w, task, `${stopped}. Put right what is in the way, then let the task go on`, at);
        } else {
          setWait(w, taskId, [{ code: 'backoff', text: `${why}. ${next} is at ${clockTime(until, at)}`, until }], until, at);
          emitTask(w, taskId, at);
        }
      }
    },
    isRetry: ({ kind, expiresAt, createdAt }) => kind === 'base_blocked' && expiresAt !== null && expiresAt - createdAt <= longest,
    retryAt: ({ wait, waitUntil }, now) => {
      if (waitUntil === null || !wait.some(({ code }) => code === 'backoff')) return null;
      const left = waitUntil - now;
      // More than it was given means that the clock has been set back.
      return left > 0 && left <= longest ? waitUntil : null;
    },
  };
};
