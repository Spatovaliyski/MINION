import { schedule } from '@orc/core';
import type { Candidate, EventType, Id, MachineLimits, ScheduleResult, StoredEvent } from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';

/** Many events per second that change nothing about who may start. */
const IRRELEVANT: ReadonlySet<EventType> = new Set(['turn.text', 'turn.tool', 'turn.activity', 'lead.wait', 'task.wait', 'task.progress']);
const MAX_TIMER_MS = 2 ** 31 - 1;
/** After a failed start, so that a lasting fault doesn't become a tight loop. */
const RETRY_MS = 5000;

/** One kind of work. Stage 4 adds the worker's. */
export interface Lane {
  /**
   * Starts it, or decides against it and changes what the scheduler sees, such as by pausing the lead.
   * `machineId`: the computer that runs it. Null for this one, as always without a task.
   */
  start(id: Id, accountId: Id, machineId: Id | null): void;
  wait(result: Extract<ScheduleResult, { kind: 'wait' }>): void;
}

export interface Dispatcher {
  /** Looks again soon. Called for every event that could matter, and by whoever knows better. */
  kick(): void;
  start(): void;
  stop(): void;
}

/** Asks the scheduler after every relevant change and at the times it names, and starts what may run. */
export const createDispatcher = (core: Core, limits: () => MachineLimits, lanes: Partial<Record<Candidate['lane'], Lane>>): Dispatcher => {
  const { store, clock, log } = core;
  let timer: NodeJS.Timeout | undefined;
  let queued = false;
  let on = false;
  let unsubscribe = () => {};

  const pass = (): void => {
    queued = false;
    if (!on) return;
    clearTimeout(timer);
    let next = Infinity;
    try {
      const now = clock();
      for (const result of schedule(store.read.schedulerInput(now, limits()))) {
        const lane = lanes[result.lane];
        if (!lane) continue;
        if (result.kind === 'wait') {
          lane.wait(result);
          if (result.until !== null) next = Math.min(next, result.until - now);
          continue;
        }
        try {
          // The scheduler has counted this one already, so the others of this pass stay valid.
          lane.start(result.id, result.accountId, result.machineId ?? null);
        } catch (error) {
          log('error', 'An agent could not be started', { lane: result.lane, id: result.id, ...describeError(error) });
          next = Math.min(next, RETRY_MS);
        }
      }
    } catch (error) {
      log('error', 'Planning the next work failed', describeError(error));
      next = Math.min(next, RETRY_MS);
    }
    if (next !== Infinity) {
      timer = setTimeout(kick, Math.min(Math.max(next, 0) + 1, MAX_TIMER_MS));
      timer.unref();
    }
  };
  /** Not at once: the caller may be a subscriber, and several changes then cost one pass. */
  const kick = (): void => {
    if (queued || !on) return;
    queued = true;
    setImmediate(pass);
  };

  return {
    kick,
    start: () => {
      on = true;
      unsubscribe = store.subscribe((events: StoredEvent[]) => {
        if (events.some(event => !IRRELEVANT.has(event.type))) kick();
      });
      kick();
    },
    stop: () => {
      on = false;
      unsubscribe();
      clearTimeout(timer);
    },
  };
};
