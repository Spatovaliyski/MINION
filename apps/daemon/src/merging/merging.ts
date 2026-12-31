import { OrcError, type HoldKind, type Id, type MachineLimits, type Ms, type TaskRecord, type Writer } from '@orc/contracts';
import type { Gates } from '@orc/gates';
import type { CommittedFiles, Git } from '@orc/git';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import type { ConfigReader } from '../projects/projectConfig.ts';
import { openHold, releaseHold } from '../tasks/holds.ts';
import { needTask } from '../tasks/steps.ts';
import { createBaseReader } from './baseConfig.ts';
import { createCheckoutWatch } from './checkoutWatch.ts';
import { closeRun, createCheckRun } from './checkRun.ts';
import { createFlagReader } from './flags.ts';
import { createFolders } from './folders.ts';
import { cleanLogs, createLogHandler } from './logs.ts';
import { createMerge } from './merge.ts';
import { createOutcomes } from './outcomes.ts';
import { createReview, type Review } from './review.ts';
import { createSlots } from './slots.ts';
import { createVerify } from './verify.ts';

const TICK_MS: Ms = 5_000;
const CLEAN_LOGS_MS: Ms = 6 * 3_600_000;
/** After a job that ended without getting its task anywhere, so that a lasting fault can't become a tight loop. */
const REST_MS: Ms = 60_000;

/** Everything between "a worker has submitted" and "the base branch has moved". */
export interface Merging {
  review: Review;
  /** After a submission. Which tasks need a check is read from the database, so nothing can get lost. */
  check(taskId: Id): Promise<void>;
  /** After a cancel: ends what runs for this task. */
  halt(taskId: Id): void;
  /** The owner's Stop. False when nothing runs that could still be stopped. */
  pause(taskId: Id): boolean;
  /** "Merge again": the owner doesn't want to wait until the app notices or tries by itself. */
  retry(w: Writer, taskId: Id, at: Ms): void;
  /** Free worker slots that a waiting check may have before the next agent. */
  reservedSlots(): number;
  /** Looks at everything again, for example because memory is free again. */
  kick(): void;
  handlers: Handlers;
  /** Puts right what the last run left and goes on with it. After the programs of the last run were ended, before anything is dispatched. */
  start(): void;
  /** Stops the gates. Their tasks stay where they are and go on at the next start. */
  stop(): Promise<void>;
}

export interface MergingParts {
  core: Core;
  git: Git;
  committed: Pick<CommittedFiles, 'list' | 'open'>;
  gates: Gates;
  readConfig: ConfigReader;
  /** What the machine allows, before anything is set aside for checks. */
  limits: () => MachineLimits;
}

interface Job {
  projectId: Id;
  isMerge: boolean;
  stop: AbortController;
}

/** Only these stop a check. A question about the task can wait for the merge, a check changes nothing. */
const STOPS_CHECKS: ReadonlySet<HoldKind> = new Set<HoldKind>(['owner_paused', 'owner_testing']);

export const createMerging = ({ core, git, committed, gates, readConfig, limits }: MergingParts): Merging => {
  const { store, clock, newId, log } = core;
  const { read } = store;
  const closing = new AbortController();
  const review = createReview(core);
  const slots = createSlots(core, limits);
  const folders = createFolders(core, git);
  const watch = createCheckoutWatch(core, git);
  const parts = {
    core,
    git,
    readBase: createBaseReader(core, readConfig),
    readFlags: createFlagReader({ git, committed, gates }),
    check: createCheckRun({ core, git, gates, folders, slots }),
    outcomes: createOutcomes(newId),
    review,
  };
  const verify = createVerify(parts);
  const merge = createMerge({ ...parts, folders, watch, closing: closing.signal });

  const jobs = new Map<Id, Job>();
  const running = new Set<Promise<void>>();
  const restUntil = new Map<Id, Ms>();
  /** When each merge was approved, for the order. After a restart, the database gives nearly the same. */
  const approvedAt = new Map<Id, Ms>();
  let queued = false;
  let on = false;
  let timer: NodeJS.Timeout | undefined;
  let logsCleanedAt = -Infinity;
  let unsubscribe = () => {};

  const begin = ({ id, projectId, state }: TaskRecord): void => {
    const isMerge = state === 'merging';
    const stop = new AbortController();
    jobs.set(id, { projectId, isMerge, stop });
    const job = (isMerge ? merge(id, stop.signal) : verify(id, stop.signal))
      .catch((error: unknown) => log('error', isMerge ? 'A merge stopped' : 'A check stopped', { taskId: id, ...describeError(error) }))
      .finally(() => {
        jobs.delete(id);
        running.delete(job);
        if (read.task(id)?.state === state && !stop.signal.aborted) restUntil.set(id, clock() + REST_MS);
        kick();
      });
    running.add(job);
  };

  const mayMerge = (task: TaskRecord, now: Ms): boolean =>
    read.activeHolds({ taskId: task.id }, now).length === 0 &&
    // It waits for the owner. Permission requests of a turn can't be open here, because none runs.
    read.pendingApprovals({ taskId: task.id }).length === 0;
  const mayCheck = (task: TaskRecord, now: Ms): boolean => !read.activeHolds({ taskId: task.id }, now).some(({ kind }) => STOPS_CHECKS.has(kind));
  const isResting = ({ id }: TaskRecord, now: Ms): boolean => {
    const left = (restUntil.get(id) ?? 0) - now;
    // More than it was given means that the clock has been set back.
    return left > 0 && left <= REST_MS;
  };

  const approvalTime = ({ id, headSha, updatedAt }: TaskRecord): Ms =>
    approvedAt.get(id) ?? (headSha === null ? null : read.mergeApproval(id, headSha)?.decidedAt) ?? updatedAt;
  /** One whose merge has begun goes on, whatever has been approved since. */
  const inOrder = (a: TaskRecord, b: TaskRecord): number =>
    Number(b.mergeRecorded) - Number(a.mergeRecorded) || b.priority - a.priority || approvalTime(a) - approvalTime(b) || a.createdAt - b.createdAt;

  /** Runs that nobody works on: the app was ended, or their end could not be stored. They would keep their slot for good. */
  const endLostRuns = (): void => {
    const lost = read.runningGateRuns().filter(({ taskId }) => !jobs.has(taskId));
    if (lost.length > 0) store.tx(w => lost.forEach(({ id }) => closeRun(w, id, { status: 'aborted', exitCode: null }, clock())));
  };

  const look = (): void => {
    queued = false;
    if (!on) return;
    try {
      endLostRuns();
      const now = clock();
      for (const { id: projectId } of read.projects()) {
        const free = read.tasks({ projectId, states: ['verifying', 'merging'] }).filter(task => !jobs.has(task.id) && !isResting(task, now));
        free.filter(task => task.state === 'verifying' && mayCheck(task, now)).forEach(begin);
        if ([...jobs.values()].some(job => job.isMerge && job.projectId === projectId)) continue;
        const next = free.filter(task => task.state === 'merging' && mayMerge(task, now)).sort(inOrder)[0];
        if (next) begin(next);
      }
      slots.serve();
    } catch (error) {
      log('error', 'Planning the next checks and merges failed', describeError(error));
    }
  };
  /** Not at once: the caller may be inside a transaction, and several changes then cost one look. */
  const kick = (): void => {
    if (queued || !on) return;
    queued = true;
    setImmediate(look);
  };

  const releaseBlocks = (taskIds: readonly Id[], now: Ms): void => {
    if (taskIds.length === 0) return;
    store.tx(w => {
      for (const taskId of taskIds) {
        for (const hold of w.activeHolds({ taskId }, now)) if (hold.kind === 'base_blocked' && hold.taskId === taskId) releaseHold(w, hold.id, 'system', now);
      }
    });
  };

  const tick = async (): Promise<void> => {
    try {
      const cleared = await watch.cleared();
      // Closed in the meantime, and the database with it.
      if (!on) return;
      const now = clock();
      releaseBlocks(cleared, now);
      if (now - logsCleanedAt > CLEAN_LOGS_MS) {
        logsCleanedAt = now;
        cleanLogs(core);
      }
    } catch (error) {
      log('error', 'Looking after merges and logs failed', describeError(error));
    }
    if (!on) return;
    kick();
    timer = setTimeout(tick, TICK_MS);
    timer.unref();
  };

  const halt = (taskId: Id): void => jobs.get(taskId)?.stop.abort(new OrcError('expired', 'This was stopped'));

  return {
    review,
    check: async () => kick(),
    halt,
    pause: taskId => {
      const paused = store.tx(w => {
        const { projectId, state, mergeRecorded } = needTask(w, taskId);
        if (state !== 'verifying' && (state !== 'merging' || mergeRecorded)) return false;
        const at = clock();
        if (!w.activeHolds({ taskId }, at).some(hold => hold.taskId === taskId && hold.kind === 'owner_paused')) {
          openHold(w, { id: newId(), projectId, taskId, questionId: null, kind: 'owner_paused', createdBy: 'owner', reason: 'Stopped by you', expiresAt: null, createdAt: at });
        }
        return true;
      });
      // The hold comes first: after a crash in between, the gates must not start again.
      if (paused) halt(taskId);
      return paused;
    },
    retry: (w, taskId, at) => {
      if (needTask(w, taskId).state !== 'merging') throw new OrcError('illegal_transition', 'Only a merge that waits can be tried again');
      for (const hold of w.activeHolds({ taskId }, at)) if (hold.kind === 'base_blocked' && hold.taskId === taskId) releaseHold(w, hold.id, 'owner', at);
      restUntil.delete(taskId);
      kick();
    },
    reservedSlots: slots.reserved,
    kick,
    handlers: { gateRunLog: createLogHandler(core) },
    start: () => {
      endLostRuns();
      folders.start();
      // What was in the way isn't known any more. Trying again shows it.
      const now = clock();
      const merging = read.tasks({ states: ['merging'] });
      releaseBlocks(merging.filter(({ id }) => read.activeHolds({ taskId: id }, now).some(hold => hold.kind === 'base_blocked' && hold.expiresAt === null)).map(({ id }) => id), now);
      on = true;
      unsubscribe = store.subscribe(events => {
        for (const event of events) {
          if (event.type === 'task.state') {
            if (event.payload.cause === 'dispatched') slots.agentStarted();
            if (event.payload.cause === 'merge_approved') approvedAt.set(event.payload.taskId, event.at);
            if (event.payload.to !== 'merging') approvedAt.delete(event.payload.taskId);
            if (event.payload.to === 'cancelled') watch.forget(event.payload.taskId);
            if (event.payload.to === 'closed') folders.removeFinished(event.payload.taskId);
          }
          if (event.type === 'hold.released' || event.type === 'approval.resolved') restUntil.clear();
          if (event.type === 'project.removed') {
            for (const job of jobs.values()) if (job.projectId === event.payload.projectId) job.stop.abort(new OrcError('expired', 'The project was removed'));
          }
        }
        if (events.some(({ type }) => type !== 'turn.text' && type !== 'turn.tool')) kick();
      });
      void tick();
    },
    stop: async () => {
      on = false;
      unsubscribe();
      clearTimeout(timer);
      const reason = new OrcError('expired', 'The app was closed');
      closing.abort(reason);
      for (const { stop } of jobs.values()) stop.abort(reason);
      const deleted = folders.stop();
      await Promise.all(running);
      await deleted;
    },
  };
};
