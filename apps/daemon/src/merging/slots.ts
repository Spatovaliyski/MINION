import { schedule } from '@orc/core';
import type { GatePhase, Id, MachineLimits, SchedulerInput, WaitReason } from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import { setWait } from '../tasks/steps.ts';

export interface SlotRequest {
  taskId: Id;
  projectId: Id;
  phase: GatePhase;
  priority: number;
}

export interface Slots {
  /**
   * `begin` takes the slot by storing a running gate run, because that is what the scheduler counts.
   * The slot is free again when no gate run of the check runs any more. Null when `signal` aborted first.
   */
  take<T extends object>(request: SlotRequest, begin: () => T, signal: AbortSignal): Promise<T | null>;
  /**
   * How many free worker slots the dispatcher has to leave alone now. Otherwise it would give every
   * one to the next agent before a waiting check could look.
   */
  reserved(): number;
  /** An agent got a slot, so the next one may go to a check again. */
  agentStarted(): void;
  /** Looks again who can have a slot. */
  serve(): void;
}

interface Waiting extends SlotRequest {
  begin(): void;
}

const freeIn = ({ slots: { worker } }: SchedulerInput): number => worker.total - worker.inUse;

/**
 * Checks use the slots of the workers. They come first, because work that is nearly finished is worth
 * more than new work. But for the last free slot, checks and agents take turns: neither a row of
 * approved merges nor a long list of tasks can then keep the other side waiting for good.
 */
export const createSlots = ({ store, clock, log }: Pick<Core, 'store' | 'clock' | 'log'>, limits: () => MachineLimits): Slots => {
  let waiting: Waiting[] = [];
  let agentsNext = false;

  const look = (): SchedulerInput => store.read.schedulerInput(clock(), limits());
  const wantedByAgent = (input: SchedulerInput): boolean => schedule(input).some(result => result.kind === 'run' && result.lane === 'worker');

  /** From the project that uses the fewest slots, as the scheduler does it. Priorities count only within a project. */
  const next = ({ projects }: SchedulerInput): Waiting => {
    const used = ({ projectId }: Waiting): number => projects.get(projectId)?.workersRunning ?? 0;
    const rank = (a: Waiting, b: Waiting): number => Number(b.phase === 'merge') - Number(a.phase === 'merge') || b.priority - a.priority;
    // The lists keep the order of arrival, which decides between equals.
    const first = [...Map.groupBy(waiting, request => request.projectId).values()].map(own => own.toSorted(rank)[0] as Waiting);
    return first.toSorted((a, b) => used(a) - used(b) || waiting.indexOf(a) - waiting.indexOf(b))[0] as Waiting;
  };

  const obstacle = (input: SchedulerInput): WaitReason | null => {
    const free = freeIn(input);
    if (input.resourceBlock) return input.resourceBlock;
    if (free < 1) return { code: 'slots', text: 'All worker slots are in use', until: null };
    if (free === 1 && agentsNext && wantedByAgent(input)) return { code: 'slots', text: 'The last free worker slot goes to an agent first', until: null };
    return null;
  };

  /** Only for the owner to read, so a failure here must not end a check. */
  const explain = (taskIds: readonly Id[], reason: WaitReason | null): void => {
    try {
      store.tx(w => taskIds.forEach(id => setWait(w, id, reason ? [reason] : [], reason?.until ?? null, clock())));
    } catch (error) {
      log('warn', 'Why a check waits could not be stored', describeError(error));
    }
  };

  const serve = (): void => {
    while (waiting.length > 0) {
      const input = look();
      const reason = obstacle(input);
      if (reason) return explain(waiting.map(({ taskId }) => taskId), reason);
      const request = next(input);
      waiting = waiting.filter(other => other !== request);
      if (freeIn(input) === 1) agentsNext = true;
      request.begin();
    }
  };

  return {
    take: (request, begin, signal) =>
      new Promise((resolve, reject) => {
        const giveUp = (): void => {
          waiting = waiting.filter(other => other !== entry);
          explain([request.taskId], null);
          resolve(null);
        };
        const entry: Waiting = {
          ...request,
          begin: () => {
            signal.removeEventListener('abort', giveUp);
            explain([request.taskId], null);
            try {
              resolve(begin());
            } catch (error) {
              reject(error);
            }
          },
        };
        if (signal.aborted) return giveUp();
        signal.addEventListener('abort', giveUp, { once: true });
        waiting.push(entry);
        serve();
      }),
    reserved: () => {
      if (waiting.length === 0) return 0;
      return agentsNext && freeIn(look()) <= 1 ? 0 : 1;
    },
    agentStarted: () => {
      agentsNext = false;
    },
    serve,
  };
};
