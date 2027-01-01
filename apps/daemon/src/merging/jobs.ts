import { OrcError, type Id, type Ms, type SetbackKind, type TaskState } from '@orc/contracts';
import type { Core } from '../core.ts';
import { RETRY_MS } from './setbacks.ts';

/** How patient the app is. Tests are less so. */
export interface Timing {
  /** Between two looks. */
  tickMs: Ms;
  /** For work without a limit of its own, such as a few commands of Git. Each of those has one, and it is shorter. */
  quietMs: Ms;
  /** On top of a limit that a gate or the setup has, which ends it by itself. */
  graceMs: Ms;
  /** For a job that was stopped to come to its end. */
  stopMs: Ms;
  retryMs: readonly Ms[];
}
export const TIMING: Timing = { tickMs: 5_000, quietMs: 30 * 60_000, graceMs: 10 * 60_000, stopMs: 2 * 60_000, retryMs: RETRY_MS };

/**
 * What the job with this signal does from now on, and after how long it should have come further. Without `limit`:
 * the usual time. Null: it waits for something else that comes to an end, or that the task says.
 */
export type Report = (signal: AbortSignal, doing: string, limit?: Ms | null) => void;

/** One check, or one step of a merge. */
export interface Job {
  projectId: Id;
  state: Extract<TaskState, 'verifying' | 'merging'>;
  /** One for a check, several for a merge. */
  taskIds: ReadonlySet<Id>;
  /** The merge can't go on without any of them. Until then, it leaves out by itself what can't merge. */
  isFixed: boolean;
  stop: AbortController;
}

/** A job has ended and this should have been the last word about its tasks, unless they say something themselves. */
export interface Ended {
  taskIds: readonly Id[];
  state: Job['state'];
  kind: SetbackKind;
  reason: string;
}

interface Watched extends Job {
  doing: string;
  limit: Ms | null;
  /** How long nothing has been heard of it. Added up from look to look, so that a sleeping computer doesn't count. */
  quiet: Ms;
  hung: string | null;
}

export interface Jobs {
  of(taskId: Id): Job | undefined;
  all(): Job[];
  /** `work` answers whether its tasks need no word about its end: another step makes sense at once, or they say why they wait. */
  begin(job: Omit<Job, 'taskIds' | 'isFixed' | 'stop'>, taskIds: readonly Id[], work: (job: Job, keep: (ids: readonly Id[]) => void) => Promise<boolean>): void;
  report: Report;
  /** Something about this task was stored, so its job goes on. */
  heard(taskId: Id): void;
  /** Stops what makes no progress, and gives up what doesn't even end then, so that somebody else can do its work. */
  watch(): void;
  /** Once nothing runs any more, apart from what was given up. */
  over(): Promise<void>;
}

const minutes = (ms: Ms): string => `${Math.max(1, Math.round(ms / 60_000))} min`;

export const createJobs = (
  { clock, log }: Pick<Core, 'clock' | 'log'>,
  { tickMs, quietMs, graceMs, stopMs }: Timing,
  /** `ended`: null when `work` said so, or when the job was stopped on purpose. */
  hooks: { onEnd(ended: Ended | null): void; reasonOf(error: unknown, taskIds: readonly Id[]): string },
): Jobs => {
  const byTask = new Map<Id, Watched>();
  const bySignal = new WeakMap<AbortSignal, Watched>();
  const running = new Map<Watched, Promise<void>>();
  let lookedAt = clock();

  /** Its tasks are free. Does nothing for a job that was given up before. */
  const end = (job: Watched, why: Pick<Ended, 'kind' | 'reason'> | null): void => {
    if (!running.delete(job)) return;
    const taskIds = [...job.taskIds];
    for (const id of taskIds) if (byTask.get(id) === job) byTask.delete(id);
    hooks.onEnd(why && { ...why, taskIds, state: job.state });
  };

  return {
    of: taskId => byTask.get(taskId),
    all: () => [...running.keys()],
    begin: ({ projectId, state }, ids, work) => {
      const stop = new AbortController();
      const job: Watched = { projectId, state, taskIds: new Set(ids), isFixed: false, stop, doing: 'the first steps', limit: quietMs, quiet: 0, hung: null };
      stop.signal.addEventListener('abort', () => (job.quiet = 0), { once: true });
      for (const id of ids) byTask.set(id, job);
      bySignal.set(stop.signal, job);
      /** The others are free from then on. They can be held, cancelled or checked, and the job goes on. */
      const keep = (kept: readonly Id[]): void => {
        // Given up in the meantime, so its tasks belong to another job.
        if (!running.has(job)) return;
        for (const id of job.taskIds) if (!kept.includes(id)) byTask.delete(id);
        job.taskIds = new Set(kept);
        job.isFixed = true;
      };
      const what = state === 'merging' ? 'merge' : 'check';
      const hung = (): Pick<Ended, 'kind' | 'reason'> | null => (job.hung === null ? null : { kind: 'hung', reason: job.hung });
      // In a later moment, so that the job is known before its work begins.
      const done = Promise.resolve()
        .then(() => work(job, keep))
        .then(
          hasMoved => end(job, hung() ?? (hasMoved || stop.signal.aborted ? null : { kind: 'failed', reason: `The ${what} ended without a result` })),
          (error: unknown) => end(job, hung() ?? (stop.signal.aborted ? null : { kind: 'failed', reason: `The ${what} broke off. ${hooks.reasonOf(error, [...job.taskIds])}` })),
        );
      running.set(job, done);
    },
    report: (signal, doing, limit) => {
      const job = bySignal.get(signal);
      if (job) Object.assign(job, { doing, limit: limit === undefined ? quietMs : limit === null ? null : limit + graceMs, quiet: 0 });
    },
    heard: taskId => {
      const job = byTask.get(taskId);
      if (job && !job.stop.signal.aborted) job.quiet = 0;
    },
    watch: () => {
      const now = clock();
      const passed = Math.min(Math.max(now - lookedAt, 0), 3 * tickMs);
      lookedAt = now;
      for (const job of [...running.keys()]) {
        const { stop, doing, taskIds } = job;
        job.quiet += passed;
        const limit = stop.signal.aborted ? stopMs : job.limit;
        if (limit === null || job.quiet <= limit) continue;
        const about = { taskIds: [...taskIds], state: job.state, doing };
        if (!stop.signal.aborted) {
          log('error', 'A check or merge has made no progress and is stopped', about);
          job.hung = `Nothing has moved for ${minutes(limit)}, so it was stopped. Its last step: ${doing}`;
          stop.abort(new OrcError('expired', 'It made no progress'));
          continue;
        }
        log('error', 'A check or merge did not end although it was stopped, so it is left alone', about);
        end(job, job.hung === null ? null : { kind: 'hung', reason: job.hung });
      }
    },
    over: async () => {
      await Promise.all(running.values());
    },
  };
};
