import { CONFLICT_PLACE_MS, OrcError, type Id, type MachineLimits, type Ms, type ProjectRecord, type ReviewFlag, type Sha, type TaskConflict, type TaskRecord, type WaitReason, type Writer } from '@orc/contracts';
import { clockTime } from '@orc/core';
import type { Gates } from '@orc/gates';
import type { CommittedFiles, Git } from '@orc/git';
import type { Core } from '../core.ts';
import { isDecidedHere, needMainProject, startsHere } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import type { ChecksThere } from '../link/checksThere.ts';
import { describeError } from '../log.ts';
import type { ConfigReader } from '../projects/projectConfig.ts';
import { filesOf } from '../tasks/conflicts.ts';
import { holdsOn, openHold, releaseHold } from '../tasks/holds.ts';
import { needTask, setWait } from '../tasks/steps.ts';
import { cut } from '../tasks/text.ts';
import { createBaseReader } from './baseConfig.ts';
import { createCheckoutWatch } from './checkoutWatch.ts';
import { createCheckRun } from './checkRun.ts';
import { createChecks } from './checks.ts';
import { createFlagReader } from './flags.ts';
import { createFolders } from './folders.ts';
import { createJobs, TIMING, type Ended, type Job, type Timing } from './jobs.ts';
import { cleanLogs, createLogHandler } from './logs.ts';
import { createMerge } from './merge.ts';
import { createOutcomes, type Outcomes } from './outcomes.ts';
import { createReview, type Review } from './review.ts';
import { closeRun } from './runs.ts';
import { createSetbacks } from './setbacks.ts';
import { createSlots } from './slots.ts';
import { createStacks } from './stacks.ts';
import { named } from './texts.ts';
import { createVerify, reasonOf } from './verify.ts';

const CLEAN_LOGS_MS: Ms = 6 * 3_600_000;
/** Until a check asks again whether the computer that may run it is there. */
const REST_MS: Ms = 60_000;
/** Of a title in the reason of another task. */
const MAX_TITLE = 80;
/** How long the facts of a branch may take to be counted. */
const COUNT_MS = 30_000;

/** Everything between "a worker has submitted" and "the base branch has moved". */
export interface Merging {
  review: Review;
  /** Sends work back that conflicts with the base branch. Its folder holds the open merge. */
  conflict: Outcomes['conflict'];
  /** After a submission. Which tasks need a check is read from the database, so nothing can get lost. */
  check(taskId: Id): Promise<void>;
  /** What needs a closer look between two commits, by the rules of the first. Null when its minion.json can't be read. */
  flags(project: ProjectRecord, base: Sha, to: Sha): Promise<ReviewFlag[] | null>;
  /** After a cancel: ends what runs for this task. */
  halt(taskId: Id): void;
  /** The owner's Stop. False when nothing runs that could still be stopped. */
  pause(taskId: Id): boolean;
  /** "Merge again": the owner doesn't want to wait until the app notices or tries by itself. */
  retry(w: Writer, taskId: Id, at: Ms): void;
  /** Whether a check or merge of this project still runs, also one that is just being ended. */
  isBusy(projectId: Id): boolean;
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
  /** Other computers that can run checks. Null in a version that can't link any. */
  helpers?: () => ChecksThere | null;
  /** For tests. */
  timing?: Partial<Timing>;
}

/** How far its merge is: recorded, made on its own branch, or only on top of others. Landing another one first would make that worthless. */
const progressOf = ({ mergeRecorded, mergeSha, stackSha }: TaskRecord): number => (mergeRecorded ? 3 : mergeSha !== null ? 2 : stackSha !== null ? 1 : 0);

export const createMerging = ({ core, git, committed, gates, readConfig, limits, helpers = () => null, timing: given }: MergingParts): Merging => {
  const { store, clock, newId, log } = core;
  const { read } = store;
  const timing: Timing = { ...TIMING, ...given };
  const closing = new AbortController();
  const review = createReview(core);
  const slots = createSlots(core, limits);
  const folders = createFolders(core, git);
  const watch = createCheckoutWatch(core, git);
  const outcomes = createOutcomes(newId);
  const setbacks = createSetbacks(newId, outcomes, timing.retryMs);
  /** What the tasks of these jobs have to be told, unless they say by themselves why they wait. Kept until that is stored. */
  const ended = new Set<Ended>();
  const jobs = createJobs(core, timing, {
    onEnd: end => {
      if (end) ended.add(end);
      kick();
    },
    reasonOf: (error, taskIds) => reasonOf(core, error, taskIds.join(', ')),
  });
  const { report } = jobs;
  const checks = createChecks({ core, here: createCheckRun({ core, git, gates, folders, slots, report }), helpers, report, closing: closing.signal });
  const parts = {
    core,
    git,
    readBase: createBaseReader(core, readConfig),
    readFlags: createFlagReader({ git, committed, gates }),
    check: checks.check,
    outcomes,
    review,
    setbacks,
    report,
  };
  const verify = createVerify(parts);
  const mergeParts = { ...parts, folders, watch, closing: closing.signal };
  const mergeSome = createStacks(mergeParts, createMerge(mergeParts));

  /** When each merge was approved, for the order. After a restart, the database gives nearly the same. */
  const approvedAt = new Map<Id, Ms>();
  /** Checks that wait for another computer, which their task says. */
  const restUntil = new Map<Id, Ms>();
  let isQueued = false;
  let on = false;
  let timer: NodeJS.Timeout | undefined;
  let tidying: { since: Ms } | null = null;
  /** What kept their merge is gone. After a start nobody knows, so trying again has to show it. */
  const cleared = new Set<Id>();
  let logsCleanedAt = -Infinity;
  let unsubscribe = () => {};

  const isSame = (a: readonly WaitReason[], b: readonly WaitReason[]): boolean => JSON.stringify(a) === JSON.stringify(b);
  /** Stored only when it differs, because every change leads to another look. */
  const explain = (waits: ReadonlyMap<TaskRecord, WaitReason[]>): void => {
    const changed = [...waits].filter(([{ wait }, reasons]) => !isSame(wait, reasons));
    if (changed.length === 0) return;
    store.tx(w => {
      for (const [{ id, state }, reasons] of changed) if (w.task(id)?.state === state) setWait(w, id, reasons, reasons[0]?.until ?? null, clock());
    });
  };

  /** `tasks`: one to check, or all of a project that may merge now, in their order. */
  const begin = (projectId: Id, state: Job['state'], tasks: readonly TaskRecord[]): void => {
    // One that waits for another computer may well go on waiting. It is cleared when its check begins.
    explain(new Map(tasks.filter(({ id }) => !restUntil.has(id)).map(task => [task, []])));
    jobs.begin({ projectId, state }, tasks.map(({ id }) => id), async ({ stop: { signal } }, keep) => {
      if (state === 'merging') {
        const free = (ids: readonly Id[]): void => {
          keep(ids);
          kick();
        };
        return mergeSome(projectId, tasks, free, signal);
      }
      let isWaiting = false;
      for (const { id } of tasks) {
        if (!(await verify(id, signal))) continue;
        restUntil.set(id, clock() + REST_MS);
        isWaiting = true;
      }
      return isWaiting;
    });
  };

  /** A task that is held or gone in the middle of a merge with others would keep all of them. Without it, they begin again. */
  const dropHeld = (now: Ms): void => {
    for (const { isFixed, taskIds, stop } of jobs.all()) {
      if (!isFixed || taskIds.size < 2) continue;
      const free = [...taskIds].filter(id => {
        const task = read.task(id);
        return task?.state === 'merging' && mayMerge(task, now);
      });
      if (free.length > 0 && free.length < taskIds.size) stop.abort(new OrcError('expired', 'One of the tasks has dropped out'));
    }
  };

  /** Of a project that moves to another computer or has moved. Its tasks stay where they are, and a recorded merge is brought to its end. */
  const dropMoved = (): void => {
    for (const { projectId, stop } of jobs.all()) {
      if (!startsHere(read, projectId)) stop.abort(new OrcError('expired', 'The project moves to another computer'));
    }
  };

  /** What keeps it is stored with the task and shown: a hold, or an open request. No turn runs, so that is the owner's approval of the merge. Any other would keep it as well, as in the last look before a merge. */
  const isKept = (task: TaskRecord, now: Ms): boolean => holdsOn(read, task, now).length > 0 || (task.state === 'merging' && read.pendingApprovals({ taskId: task.id }).length > 0);
  const mayMerge = (task: TaskRecord, now: Ms): boolean => !isKept(task, now);
  /** It is tried again in a moment. Until then nobody passes it, or what it has done so far would be for nothing. */
  const keepsPlace = (task: TaskRecord, now: Ms): boolean => {
    if (progressOf(task) === 0 || read.pendingApprovals({ taskId: task.id }).length > 0) return false;
    const holds = holdsOn(read, task, now);
    return holds.length > 0 && holds.every(setbacks.isRetry);
  };

  const approvalTime = ({ id, headSha, updatedAt }: TaskRecord): Ms =>
    approvedAt.get(id) ?? (headSha === null ? null : read.mergeApproval(id, headSha)?.decidedAt) ?? updatedAt;
  /** When its conflict came, for one that has kept its place since. */
  const placeOf = ({ conflict }: TaskRecord, now: Ms): Ms => (conflict !== null && now >= conflict.at && now - conflict.at < CONFLICT_PLACE_MS ? conflict.at : Number.MAX_SAFE_INTEGER);
  /** One whose merge has begun goes on, whatever has been approved since. Then those that have just resolved a conflict. */
  const inOrder = (a: TaskRecord, b: TaskRecord, now: Ms): number =>
    progressOf(b) - progressOf(a) || placeOf(a, now) - placeOf(b, now) || b.priority - a.priority || approvalTime(a) - approvalTime(b) || a.createdAt - b.createdAt;

  /**
   * Runs that nobody works on: the app was ended, or their end could not be stored. They would keep their slot for good,
   * so this goes for every project, whichever computer decides about it. Those of a helper that may still be at it
   * stay open until its job has ended, also after a restart.
   */
  const endLostRuns = (): void => {
    const lost = read.runningGateRuns().filter(({ taskId, machineId }) => !jobs.of(taskId) && !(machineId !== undefined && helpers()?.holds(taskId, machineId)));
    if (lost.length > 0) store.tx(w => lost.forEach(({ id }) => closeRun(w, id, { status: 'aborted', exitCode: null }, clock())));
  };

  /**
   * The one place that sees to it that a task in a check or merge has a job or a reason. A job can end in many ways, and
   * each should have said why. What none of them has said is stored here, and the task is tried again or goes to the owner.
   */
  const settleEnded = (now: Ms): void => {
    for (const end of ended) {
      store.tx(w => {
        const silent = end.taskIds.flatMap(id => {
          const task = w.task(id);
          // Another computer decides about it by now, so nothing is written. When it is back, it simply begins again.
          return task?.state === end.state && isDecidedHere(w, task.projectId) && !jobs.of(id) && !isKept(task, now) ? [task] : [];
        });
        if (silent.length > 0) setbacks.add(w, silent, end.kind, end.reason, now);
      });
      ended.delete(end);
    }
  };

  const queued = (text: string, tasks: readonly TaskRecord[], until: Ms | null = null): WaitReason => ({ code: 'queue', text, until, taskIds: tasks.map(({ id }) => id) });
  const titles = (tasks: readonly TaskRecord[]): string => named(tasks.map(({ title }) => `"${cut(title, MAX_TITLE)}"`));

  /**
   * One of these that resolves a conflict in files that this task changes as well. It was there first, and this one landing now would
   * give it the next conflict. Only for a while, and not while it waits for the owner.
   */
  const resolving = (task: TaskRecord, others: readonly TaskRecord[], now: Ms): TaskRecord | null => {
    const mine = new Set(filesOf(task));
    // Counted in a moment. A Git that can't say it keeps nobody for longer.
    const isCounted = task.facts?.headSha === task.headSha || now - task.stateSince >= COUNT_MS;
    return (
      others.find(other => {
        const { id, conflict } = other;
        // Two of them: the older conflict goes first, so that they never wait for each other.
        if (id === task.id || conflict === null || placeOf(other, now) >= placeOf(task, now)) return false;
        if (isKept(other, now) || read.pendingApprovals({ taskId: id }).length > 0) return false;
        return !isCounted || [...conflict.files, ...filesOf(other)].some(file => mine.has(file));
      }) ?? null
    );
  };

  const planMerges = (projectId: Id, merging: readonly TaskRecord[], now: Ms): void => {
    const waits = new Map<TaskRecord, WaitReason[]>();
    const ready: TaskRecord[] = [];
    for (const task of merging.filter(({ id }) => !jobs.of(id))) {
      const isLandedWith = (other: TaskRecord): boolean => task.mergeRecorded && task.stackTopSha !== null && other.mergeRecorded && other.stackTopSha === task.stackTopSha;
      const kept = merging.filter(other => isLandedWith(other) && !mayMerge(other, now));
      if (!mayMerge(task, now)) waits.set(task, []);
      else if (kept.length > 0) waits.set(task, [queued(`Lands together with ${titles(kept)}, which can't go on now`, kept)]);
      else ready.push(task);
    }
    const inRound = merging.filter(({ id }) => jobs.of(id));
    // Also while the last step of a round has no tasks any more.
    const isBusy = jobs.all().some(job => job.state === 'merging' && job.projectId === projectId);
    const first = merging.filter(task => keepsPlace(task, now));
    let reason: WaitReason | null = null;
    if (isBusy) reason = queued(`Merges in the next round${inRound.length > 0 ? `, after ${titles(inRound)}` : ''}`, inRound);
    else if (first.length > 0) {
      const until = Math.max(...first.flatMap(task => holdsOn(read, task, now).map(({ expiresAt }) => expiresAt as Ms)));
      reason = queued(`Merges after ${titles(first)}, where something went wrong and the next try is at ${clockTime(until, now)}`, first, until);
    }
    if (reason) for (const task of ready) waits.set(task, [reason]);
    const atWork = ready.length === 0 || reason ? [] : read.tasks({ projectId, states: ['ready', 'running', 'verifying', 'review'] }).filter(({ backlog }) => !backlog);
    const free = ready.filter(task => {
      // Its merge has begun, so it is the one that was first.
      const first = progressOf(task) > 0 ? null : resolving(task, atWork, now);
      if (!first) return true;
      const until = (first.conflict as TaskConflict).at + CONFLICT_PLACE_MS;
      waits.set(task, [queued(`Merges after ${titles([first])}, which resolves a conflict in the same files. At ${clockTime(until, now)} at the latest`, [first], until)]);
      return false;
    });
    explain(waits);
    if (!reason && free.length > 0) begin(projectId, 'merging', free.sort((a, b) => inOrder(a, b, now)));
  };

  const isResting = ({ id }: TaskRecord, now: Ms): boolean => {
    const left = (restUntil.get(id) ?? 0) - now;
    // More than it was given means that the clock has been set back.
    return left > 0 && left <= REST_MS;
  };

  const plan = (projectId: Id, now: Ms): void => {
    if (!isDecidedHere(read, projectId)) return;
    const untold = new Set([...ended].flatMap(({ taskIds }) => taskIds));
    const tasks = read.tasks({ projectId, states: ['verifying', 'merging'] }).filter(({ id }) => !untold.has(id));
    if (!startsHere(read, projectId)) {
      const why = read.schedulerInput(now, limits()).projects.get(projectId)?.block;
      return explain(new Map(tasks.filter(task => !jobs.of(task.id)).map(task => [task, why && !isKept(task, now) ? [why] : []])));
    }
    for (const task of tasks) if (task.state === 'verifying' && !isResting(task, now) && !jobs.of(task.id) && !isKept(task, now) && setbacks.retryAt(task, now) === null) begin(projectId, 'verifying', [task]);
    planMerges(projectId, tasks.filter(({ state }) => state === 'merging'), now);
  };

  const look = (): void => {
    isQueued = false;
    if (!on) return;
    const now = clock();
    // One that fails, for example with a full disk, must not keep the others. All of it is done again with the next look.
    const attempt = (job: () => void): void => {
      try {
        job();
      } catch (error) {
        log('error', 'Planning the next checks and merges failed', describeError(error));
      }
    };
    attempt(endLostRuns);
    attempt(() => settleEnded(now));
    attempt(() => releaseCleared(now));
    attempt(dropMoved);
    attempt(() => dropHeld(now));
    attempt(() => read.projects().forEach(({ id }) => attempt(() => plan(id, now))));
    attempt(slots.serve);
  };
  /** Not at once: the caller may be inside a transaction, and several changes then cost one look. */
  const kick = (): void => {
    if (isQueued || !on) return;
    isQueued = true;
    setImmediate(look);
  };

  const goesOnHere = (taskId: Id): boolean => {
    const task = read.task(taskId);
    return task !== null && startsHere(read, task.projectId);
  };

  const releaseBlocks = (taskIds: readonly Id[], now: Ms): void => {
    if (taskIds.length === 0) return;
    store.tx(w => {
      for (const taskId of taskIds) {
        for (const hold of w.activeHolds({ taskId }, now)) if (hold.kind === 'base_blocked' && hold.taskId === taskId) releaseHold(w, hold.id, 'system', now);
      }
    });
  };

  /** Those of a project that another computer decides about wait until it is back. */
  const releaseCleared = (now: Ms): void => {
    const free = [...cleared].filter(goesOnHere);
    releaseBlocks(free, now);
    free.forEach(id => cleared.delete(id));
  };

  /** What the owner has cleared up. Without waiting for it in `tick`: one that never answers must not keep everything else. */
  const tidy = (now: Ms): void => {
    if (tidying && Math.abs(now - tidying.since) < timing.stopMs) return;
    const mine = (tidying = { since: now });
    void watch
      .cleared(goesOnHere)
      .then(ids => {
        ids.forEach(id => cleared.add(id));
        kick();
      })
      .catch((error: unknown) => log('error', 'Looking after merges failed', describeError(error)))
      .finally(() => {
        if (tidying === mine) tidying = null;
      });
  };

  const tick = (): void => {
    timer = setTimeout(tick, timing.tickMs);
    timer.unref();
    const now = clock();
    jobs.watch();
    tidy(now);
    if (now - logsCleanedAt > CLEAN_LOGS_MS) {
      logsCleanedAt = now;
      try {
        cleanLogs(core);
      } catch (error) {
        log('error', 'Looking after logs failed', describeError(error));
      }
    }
    kick();
  };

  const halt = (taskId: Id): void => jobs.of(taskId)?.stop.abort(new OrcError('expired', 'This was stopped'));

  return {
    review,
    flags: async ({ id, rootPath }, base, to) => {
      const { config } = await parts.readBase(id, base);
      return config ? parts.readFlags({ rootPath, from: base, to, base, config }) : null;
    },
    conflict: outcomes.conflict,
    check: async () => kick(),
    halt,
    pause: taskId => {
      const paused = store.tx(w => {
        const { projectId, state, mergeRecorded } = needTask(w, taskId);
        needMainProject(w, projectId);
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
      const { projectId, state, stackTopSha } = needTask(w, taskId);
      needMainProject(w, projectId);
      if (state !== 'merging') throw new OrcError('illegal_transition', 'Only a merge that waits can be tried again');
      // Those that were checked together with it wait for the same, and can only land together.
      const same = stackTopSha === null ? [] : w.tasks({ projectId, states: ['merging'] }).filter(task => task.stackTopSha === stackTopSha);
      for (const id of new Set([taskId, ...same.map(task => task.id)])) {
        for (const hold of w.activeHolds({ taskId: id }, at)) if (hold.kind === 'base_blocked' && hold.taskId === id) releaseHold(w, hold.id, 'owner', at);
        // Somebody has looked at it, so it gets all its tries again.
        w.updateTask(id, { setbacks: {} }, at);
      }
      kick();
    },
    isBusy: projectId => jobs.all().some(job => job.projectId === projectId),
    reservedSlots: slots.reserved,
    kick,
    handlers: { gateRunLog: createLogHandler(core) },
    start: () => {
      endLostRuns();
      folders.start();
      const now = clock();
      for (const { id } of read.tasks({ states: ['merging'] })) {
        if (read.activeHolds({ taskId: id }, now).some(hold => hold.kind === 'base_blocked' && hold.expiresAt === null)) cleared.add(id);
      }
      releaseCleared(now);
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
          if (event.type === 'task.updated') jobs.heard(event.payload.task.id);
          if (event.type === 'gate.started' || event.type === 'gate.finished') jobs.heard(event.payload.run.taskId);
          // The owner may have let it go on here, so its checks need no other computer any more.
          if (event.type === 'task.updated' && event.payload.task.makers !== undefined) restUntil.delete(event.payload.task.id);
          if (event.type === 'hold.released' || event.type === 'approval.resolved') restUntil.clear();
          // A helper is there or has room again, so nobody has to wait any longer. Only those it can help: each try costs a look at the commit.
          if (event.type === 'machine.updated' || event.type === 'machine.paired') for (const id of [...restUntil.keys()]) if (checks.hasPlace(id)) restUntil.delete(id);
          if (event.type === 'project.removed') {
            for (const job of jobs.all()) if (job.projectId === event.payload.projectId) job.stop.abort(new OrcError('expired', 'The project was removed'));
          }
        }
        if (events.some(({ type }) => type !== 'turn.text' && type !== 'turn.tool' && type !== 'turn.activity')) kick();
      });
      tick();
    },
    stop: async () => {
      on = false;
      unsubscribe();
      clearTimeout(timer);
      const reason = new OrcError('expired', 'The app was closed');
      closing.abort(reason);
      for (const { stop } of jobs.all()) stop.abort(reason);
      const deleted = folders.stop();
      await jobs.over();
      await deleted;
    },
  };
};
