/**
 * The only place where merged work leaves this computer. Every push is a `PushChoice` that somebody permitted:
 * exact commits and an exact place. It is stored before anything is sent, so after a crash the same push is
 * looked at again, and Git asks the remote first what it has.
 */
import { createRanges, tasksOfCommits, type GraphCommit } from '@orc/core';
import type { Git, PushResult } from '@orc/git';
import { MAX_PUSH_COMMITS, OrcError, type ApprovalRecord, type Id, type Ms, type ProjectRecord, type PushChoice, type PushFailure, type PushList, type PushRecord, type PushSetupProblem, type PushView, type PushWhy, type Reader, type Sha, type TaskRecord, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need, needMainProject, needProject, startsHere } from '../emit.ts';
import type { Handler, Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { redact } from '../redact.ts';
import { post } from '../tasks/post.ts';
import { emitTask, needTask } from '../tasks/steps.ts';
import { cut } from '../tasks/text.ts';
import { PROBLEMS } from './texts.ts';

const TICK_MS: Ms = 5_000;
/** Only when the remote couldn't be reached, and only where nobody waits in front of the page. */
const RETRIES_MS: readonly Ms[] = [30_000, 2 * 60_000, 10 * 60_000];
/** After Git could not even say what there is to push. */
const REST_MS: Ms = 60_000;
/** More can't be told apart by their tasks any more, and then the owner is asked. */
const MAX_COMMITS = 2_000;
const MAX_TITLE = 200;

/** What the Manager's tool answers. */
export interface PushAnswer {
  status: 'pushing' | 'waiting_for_owner' | 'nothing_to_push' | 'not_possible';
  note: string;
}

export interface Pushing {
  /** The Manager asks. What Git has to say comes first, so the change itself waits for nothing. */
  request(projectId: Id, reason: string | null): Promise<(w: Writer, at: Ms) => PushAnswer>;
  /** The owner lets the Manager push the work of this task once, or takes that back. */
  allow(taskId: Id, allowed: boolean): Promise<void>;
  /** A request to push belongs to no turn and no task, so it is decided here. */
  decide(next: Handler<'decideApproval'> | undefined): Handler<'decideApproval'>;
  /** Whether Git may still be sending something of this project. */
  isBusy(projectId: Id): boolean;
  handlers: Handlers;
  start(): void;
  /** Ends a running push. It is looked at again at the next start. */
  stop(): Promise<void>;
}

interface Waiting {
  problem: null;
  choice: PushChoice;
  list: PushList;
  commits: readonly GraphCommit[];
  taskOf: ReadonlyMap<Sha, Id>;
  /** All of them are in `commits`. */
  isComplete: boolean;
}
type Survey = Waiting | { problem: PushSetupProblem; headSha: Sha };

/** Belongs into the transaction in which a merge lands: whatever has to be pushed after it is then never forgotten. */
export const afterMerge = (w: Writer, newId: () => Id, { id, projectId, headSha }: TaskRecord): void => {
  if (needProject(w, projectId).pushPolicy === 'auto' || (headSha !== null && w.pushWish(id, headSha))) w.savePush(projectId, { due: newId() });
};

const samePlace = (a: PushChoice['remote'], b: PushChoice['remote']): boolean => a.address === b.address && a.branch === b.branch;
const pendingPush = (read: Reader, projectId: Id): ApprovalRecord | null => read.pendingApprovals({ projectId }).find(({ detail }) => detail.kind === 'push') ?? null;

export const createPushing = ({ store, clock, newId, log }: Core, git: Pick<Git, 'head' | 'isAncestor' | 'push' | 'pushPlace' | 'unpushed'>): Pushing => {
  const { read } = store;
  const closing = new AbortController();
  const running = new Map<Id, { stop: AbortController; done: Promise<void> }>();
  const restUntil = new Map<Id, Ms>();
  let on = false;
  let queued = false;
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe = () => {};

  /** `to`: up to this commit instead of all of the base branch. */
  const survey = async ({ id, rootPath, baseBranch }: ProjectRecord, to?: Sha): Promise<Survey> => {
    const headSha = to ?? (await git.head(rootPath, baseBranch));
    const place = await git.pushPlace(rootPath, baseBranch);
    if (!place.ok) return { problem: place.problem, headSha };
    // It could never be shown, and what is not shown can't be permitted.
    if (redact(place.remote.address) !== place.remote.address) return { problem: 'address', headSha };
    const { fromSha, remote } = place;
    const { commits, count } = await git.unpushed(rootPath, fromSha, headSha, MAX_COMMITS);
    const here = new Set(commits.map(({ sha }) => sha));
    const merges = read
      .tasks({ projectId: id, states: ['merged'] })
      .flatMap(({ id: taskId, mergeSha, mergeBaseSha }) => (mergeSha !== null && mergeBaseSha !== null && here.has(mergeSha) ? [{ taskId, mergeSha, mergeBaseSha }] : []));
    const taskOf = tasksOfCommits(commits, merges);
    return {
      problem: null,
      choice: { headSha, fromSha, remote },
      list: {
        fromSha,
        count,
        others: count - taskOf.size,
        commits: commits.slice(0, MAX_PUSH_COMMITS).map(({ sha, subject }) => ({ sha, title: cut(redact(subject), MAX_TITLE), taskId: taskOf.get(sha) ?? null })),
      },
      commits,
      taskOf,
      isComplete: commits.length === count,
    };
  };

  const changed = (w: Writer, projectId: Id, at: Ms): void => void w.emit({ type: 'push.changed', payload: { projectId }, projectId, at });

  const expire = (w: Writer, { id, projectId }: ApprovalRecord, status: 'allowed' | 'denied' | 'expired', at: Ms): void => {
    if (!w.resolveApproval(id, status, at)) throw new OrcError('expired', 'This request can no longer be answered');
    w.emit({ type: 'approval.resolved', payload: { approvalId: id, status }, projectId, at });
  };

  const setMayPush = (w: Writer, taskId: Id, mayPush: boolean, at: Ms): void => {
    const task = need(w.task(taskId), 'task');
    if (task.mayPush === mayPush) return;
    // The last change of a merged task is shown as the time of its merge.
    w.updateTask(taskId, { mayPush }, task.state === 'merged' ? task.updatedAt : at);
    emitTask(w, taskId, at);
  };

  /** From here on the push will happen, also when the app is ended now. */
  const want = (w: Writer, projectId: Id, choice: PushChoice, by: NonNullable<PushRecord['by']>, at: Ms): void => {
    w.savePush(projectId, { id: newId(), choice, by, state: 'wanted', attempts: 0, notBefore: null, failure: null });
    changed(w, projectId, at);
  };

  /** Shows the owner exactly these commits. There is one request in a project at most, and a newer list takes the place of an older one. */
  const ask = (w: Writer, project: ProjectRecord, { choice, list }: Waiting, why: PushWhy, reason: string | null, at: Ms): void => {
    const open = pendingPush(w, project.id);
    if (open?.detail.kind === 'push' && open.detail.headSha === choice.headSha && open.detail.fromSha === choice.fromSha && samePlace(open.detail.remote, choice.remote)) return;
    if (open) expire(w, open, 'expired', at);
    const id = newId();
    const { headSha, remote } = choice;
    w.createApproval({ id, projectId: project.id, turnId: null, taskId: null, title: `Push ${project.baseBranch} to ${remote.name}`, detail: { kind: 'push', headSha, remote, why, reason, ...list }, createdAt: at });
    w.emit({ type: 'approval.created', payload: { approval: need(w.approval(id), 'approval') }, projectId: project.id, at });
  };

  const tellLead = (w: Writer, projectId: Id, key: string, body: string, at: Ms): void =>
    // The owner knows already, and the Manager can do nothing about it, so no turn is started for this.
    void post(w, newId, { key, projectId, taskId: null, sender: 'system', recipient: 'lead', body, badge: 'update', wakes: false }, at);

  const failureOf = (error: unknown): PushFailure['detail'] => (error instanceof OrcError && error.code !== 'internal' ? cut(redact(error.message), 500) : null);

  /** After a merge: what goes by itself, and what the owner has to see first. */
  const evaluate = async (project: ProjectRecord, due: Id): Promise<void> => {
    const { id: projectId } = project;
    const all = await survey(project);
    /** Another merge may have landed meanwhile. That one is looked at next. */
    const finish = (job: (w: Writer, at: Ms) => void): void =>
      store.tx(w => {
        if (w.push(projectId).due !== due || !startsHere(w, projectId)) return;
        w.savePush(projectId, { due: null });
        job(w, clock());
      });
    if (all.problem !== null || all.taskOf.size === 0) return finish(() => {});
    const merged = new Set(all.taskOf.values());
    const isAuto = needProject(read, projectId).pushPolicy === 'auto';
    const wishes = [...merged].flatMap(taskId => {
      const { headSha, mergeSha } = need(read.task(taskId), 'task');
      const wish = headSha === null ? null : read.pushWish(taskId, headSha);
      return wish ? [{ taskId, mergeSha: mergeSha as Sha, approvalId: need(read.mergeApproval(taskId, headSha as Sha), 'approval').id, wish }] : [];
    });
    // Up to the newest merge that was approved with a push. What came after it was not part of that.
    const last = isAuto ? null : all.commits.find(({ sha }) => wishes.some(({ mergeSha }) => mergeSha === sha));
    if (!isAuto && !last) return finish(() => {});
    const waiting = last ? await survey(project, last.sha) : all;
    if (waiting.problem !== null) return finish(() => {});

    const rangeOf = createRanges(waiting.commits);
    const seen = new Set(wishes.filter(({ wish }) => samePlace(wish.remote, waiting.choice.remote)).flatMap(({ wish }) => [...rangeOf({ from: wish.fromSha, to: wish.headSha })]));
    const isCovered = (sha: Sha): boolean => {
      const taskId = waiting.taskOf.get(sha);
      return seen.has(sha) || (taskId !== undefined && (isAuto || wishes.some(wish => wish.taskId === taskId && samePlace(wish.wish.remote, waiting.choice.remote))));
    };
    const mayGo = waiting.isComplete && waiting.commits.every(({ sha }) => isCovered(sha));
    finish((w, at) => {
      // Changed by the owner since.
      if ((needProject(w, projectId).pushPolicy === 'auto') !== isAuto) return void w.savePush(projectId, { due: newId() });
      if (mayGo) return want(w, projectId, waiting.choice, isAuto ? 'auto' : 'merge', at);
      ask(w, project, waiting, isAuto ? 'own_commits' : 'moved', null, at);
      // The request stands for them from now on. After a no, nothing may bring them back.
      for (const { approvalId } of wishes) w.setPushWish(approvalId, null);
    });
  };

  /** Permissions for single tasks and wishes that this push has fulfilled. */
  const spent = async ({ id: projectId, rootPath }: ProjectRecord, headSha: Sha): Promise<{ taskId: Id; approvalId: Id | null }[]> => {
    const found = [];
    for (const task of read.tasks({ projectId, states: ['merged'] })) {
      const hasWish = task.headSha !== null && read.pushWish(task.id, task.headSha) !== null;
      if ((!task.mayPush && !hasWish) || task.mergeSha === null || !(await git.isAncestor(rootPath, task.mergeSha, headSha))) continue;
      found.push({ taskId: task.id, approvalId: hasWish ? (read.mergeApproval(task.id, task.headSha as Sha)?.id ?? null) : null });
    }
    return found;
  };

  const attempt = async (project: ProjectRecord, push: PushRecord, signal: AbortSignal): Promise<void> => {
    const { id: projectId, rootPath, baseBranch } = project;
    const choice = push.choice as PushChoice;
    let result: PushResult;
    try {
      result = await git.push(rootPath, baseBranch, choice, { signal });
    } catch (error) {
      log('error', 'A push failed inside MINION', { projectId, ...describeError(error) });
      result = { ok: false, problem: 'failed', detail: failureOf(error) };
    }
    // Nobody knows how far it got. The next start looks at the remote.
    if (signal.aborted) return;
    const isAsked = push.by === 'request' || push.by === 'lead';

    if (result.ok) {
      const done = await spent(project, choice.headSha).catch(() => []);
      const open = pendingPush(read, projectId);
      const isAnswered = open?.detail.kind === 'push' && (await git.isAncestor(rootPath, open.detail.headSha, choice.headSha).catch(() => false));
      log('info', 'Pushed', { projectId, sha: choice.headSha, already: result.already });
      return store.tx(w => {
        const at = clock();
        for (const { taskId, approvalId } of done) {
          setMayPush(w, taskId, false, at);
          if (approvalId !== null) w.setPushWish(approvalId, null);
        }
        if (open && isAnswered && w.approval(open.id)?.status === 'pending') expire(w, open, 'expired', at);
        // Another push was permitted while this one ran.
        if (w.push(projectId).id === push.id) w.savePush(projectId, { id: null, choice: null, by: null, state: 'idle', attempts: 0, notBefore: null, failure: null });
        changed(w, projectId, at);
        if (isAsked) tellLead(w, projectId, `pushed:${push.id}`, `The push you asked for is done: ${baseBranch} is on ${choice.remote.name} up to commit ${choice.headSha}.`, at);
      });
    }

    const { problem } = result;
    const detail = result.detail && cut(redact(result.detail), 500);
    log('warn', 'A push did not work', { projectId, problem, detail });
    const isOff = problem === 'unreachable' || problem === 'timeout';
    // The remote isn't where it was, so there is another list to decide about.
    const again = problem === 'changed' && isAsked ? await survey(project).catch(() => null) : null;
    store.tx(w => {
      if (w.push(projectId).id !== push.id) return;
      const at = clock();
      const wait = RETRIES_MS[push.attempts];
      const idle = { id: null, choice: null, by: null, state: 'idle', attempts: 0, notBefore: null, failure: null } as const;
      if (isOff && wait !== undefined && push.by !== 'button' && push.by !== 'request') {
        w.savePush(projectId, { attempts: push.attempts + 1, notBefore: at + wait, failure: { problem, detail, at } });
      } else if (problem === 'changed' && (push.by === 'auto' || push.by === 'merge')) {
        w.savePush(projectId, { ...idle, due: newId() });
      } else if (again?.problem === null && again.list.count > 0) {
        w.savePush(projectId, idle);
        ask(w, project, again, 'changed', null, at);
      } else {
        w.savePush(projectId, { state: 'failed', notBefore: null, failure: { problem, detail, at } });
        if (isAsked) tellLead(w, projectId, `push-failed:${push.id}`, `The push you asked for did not work. ${PROBLEMS[problem]}. The merged work stays as it is. The owner sees this and can try again, so don't ask again unless they want it.`, at);
      }
      changed(w, projectId, at);
    });
  };

  const isReady = ({ state, notBefore, due }: PushRecord, now: Ms): boolean => {
    // More than the longest wait means that the clock has been set back.
    const waits = notBefore !== null && notBefore > now && notBefore - now <= RETRIES_MS.at(-1)!;
    return state === 'wanted' ? !waits : due !== null;
  };

  const work = async (projectId: Id, signal: AbortSignal): Promise<void> => {
    while (!signal.aborted) {
      const project = read.project(projectId);
      const push = read.push(projectId);
      if (!project || !startsHere(read, projectId) || !isReady(push, clock())) return;
      if (push.state === 'wanted') await attempt(project, push, signal);
      else await evaluate(project, push.due as Id);
    }
  };

  const look = (): void => {
    queued = false;
    if (!on) return;
    const now = clock();
    for (const { id } of read.projects()) {
      if (running.has(id) || !startsHere(read, id) || (restUntil.get(id) ?? 0) > now || !isReady(read.push(id), now)) continue;
      restUntil.delete(id);
      const stop = new AbortController();
      const done = work(id, AbortSignal.any([stop.signal, closing.signal]))
        .catch((error: unknown) => {
          if (closing.signal.aborted) return;
          log('error', 'What has to be pushed could not be looked up', { projectId: id, ...describeError(error) });
          restUntil.set(id, clock() + REST_MS);
        })
        .finally(() => {
          running.delete(id);
          kick();
        });
      running.set(id, { stop, done });
    }
  };
  const kick = (): void => {
    if (queued || !on) return;
    queued = true;
    setImmediate(look);
  };
  const tick = (): void => {
    kick();
    timer = setTimeout(tick, TICK_MS);
    timer.unref();
  };

  const view = async (projectId: Id): Promise<PushView> => {
    const project = needProject(read, projectId);
    const found = await survey(project);
    const { state, attempts, failure } = read.push(projectId);
    if (found.problem !== null) {
      return { remote: null, problem: found.problem, headSha: found.headSha, list: { fromSha: null, count: 0, others: 0, commits: [] }, taskIds: [], state: 'idle', failure: null };
    }
    const { choice, list, taskOf } = found;
    // The owner may have pushed it themselves since.
    const isOver = list.count === 0;
    const now = state === 'wanted' ? (attempts > 0 ? 'retrying' : 'pushing') : state === 'failed' && !isOver ? 'failed' : 'idle';
    return { remote: choice.remote, problem: null, headSha: choice.headSha, list, taskIds: [...new Set(taskOf.values())], state: now, failure: now === 'idle' || now === 'pushing' ? null : failure };
  };

  /** "Push by itself" was switched off, or the project is gone: what nobody permitted otherwise must not go any more. */
  const dropAuto = (projectId: Id): void => {
    if (read.push(projectId).state !== 'wanted' || read.push(projectId).by !== 'auto') return;
    running.get(projectId)?.stop.abort();
    store.tx(w => {
      w.savePush(projectId, { id: null, choice: null, by: null, state: 'idle', attempts: 0, notBefore: null, failure: null });
      changed(w, projectId, clock());
    });
  };

  return {
    request: async (projectId, reason) => {
      const project = needProject(read, projectId);
      const found = await survey(project).catch((error: unknown) => {
        log('error', 'What has to be pushed could not be looked up', { projectId, ...describeError(error) });
        return null;
      });
      return (w, at) => {
        if (found === null) return { status: 'not_possible', note: 'Git could not say what there is to push. The log of the app has the details.' };
        if (found.problem !== null) return { status: 'not_possible', note: `${PROBLEMS[found.problem]}.` };
        const { list, choice } = found;
        const { name } = choice.remote;
        if (w.push(projectId).state === 'wanted') return { status: 'pushing', note: `A push to ${name} is under way.` };
        if (list.count === 0) return { status: 'nothing_to_push', note: `Everything on ${project.baseBranch} is on ${name} already.` };
        const waitsForOwner: PushAnswer = { status: 'waiting_for_owner', note: 'The owner sees the commits and decides. Nothing is pushed before that. Go on with your work, news follows.' };
        if (pendingPush(w, projectId)) return waitsForOwner;
        const tasks = [...new Set(found.taskOf.values())].map(id => need(w.task(id), 'task'));
        const allowed = tasks.filter(({ mayPush }) => mayPush);
        const isAuto = needProject(w, projectId).pushPolicy === 'auto';
        if (found.isComplete && list.others === 0 && (isAuto || allowed.length === tasks.length)) {
          // One push for each permission, however it ends.
          for (const { id } of allowed) setMayPush(w, id, false, at);
          want(w, projectId, choice, 'lead', at);
          return { status: 'pushing', note: `The owner allowed this before, so ${list.count === 1 ? 'one commit goes' : `${list.count} commits go`} to ${name} now. News follows.` };
        }
        ask(w, project, found, allowed.length > 0 ? 'mixed' : 'manager', reason, at);
        return waitsForOwner;
      };
    },
    allow: async (taskId, allowed) => {
      const task = needTask(read, taskId);
      needMainProject(read, task.projectId);
      if (allowed && task.kind === 'report') throw new OrcError('rule_broken', 'This task ends in a report, so there is nothing to push');
      const waits = !allowed || task.state !== 'merged' ? null : await survey(needProject(read, task.projectId));
      store.tx(w => {
        const { state } = needTask(w, taskId);
        const isOver = state === 'cancelled' || state === 'closed' || state === 'accepted';
        const isGone = state === 'merged' && (waits === null || waits.problem !== null || ![...waits.taskOf.values()].includes(taskId));
        if (allowed && (isOver || isGone)) throw new OrcError('conflict', isOver ? `This task is already ${state}` : 'The work of this task does not wait to be pushed');
        setMayPush(w, taskId, allowed, clock());
      });
    },
    decide: next => (request, visitor) => {
      const { params, body } = request;
      const approval = need(read.approval(params.id), 'approval');
      const { detail, projectId } = approval;
      if (detail.kind !== 'push') {
        if (!next) throw new OrcError('expired', 'This request can no longer be answered');
        return next(request, visitor);
      }
      if (body.remember || body.push) throw new OrcError('rule_broken', 'A push is allowed once, and only as it was shown');
      needMainProject(read, projectId);
      if (approval.status !== 'pending') throw new OrcError('expired', 'This request can no longer be answered');
      if (body.headSha !== detail.headSha) throw new OrcError('stale', 'This request is about other commits than those you saw', { headSha: detail.headSha });
      store.tx(w => {
        const at = clock();
        const { headSha, fromSha, remote, why } = detail;
        const isManagers = why === 'manager' || why === 'mixed' || why === 'changed';
        if (body.decision === 'allow') {
          expire(w, approval, 'allowed', at);
          return want(w, projectId, { headSha, fromSha, remote }, isManagers ? 'request' : 'button', at);
        }
        expire(w, approval, 'denied', at);
        if (isManagers) tellLead(w, projectId, `push-declined:${approval.id}`, "The owner doesn't want to push now. Nothing was pushed. Don't ask again unless they want it.", at);
      });
      return { ok: true };
    },
    isBusy: projectId => running.has(projectId),
    handlers: {
      getPush: ({ params: { id } }) => view(id),
      push: ({ params: { id }, body }) => {
        needMainProject(read, id);
        store.tx(w => {
          const push = w.push(id);
          // Pressed twice, or on two devices.
          if (push.state === 'wanted' && push.attempts === 0 && push.choice?.headSha === body.headSha) return;
          want(w, id, body, 'button', clock());
        });
        return view(id);
      },
    },
    start: () => {
      on = true;
      unsubscribe = store.subscribe(events => {
        for (const event of events) {
          if (event.type === 'project.updated' && event.payload.project.pushPolicy === 'ask') dropAuto(event.payload.project.id);
          // What another computer decides about now must not go online from here.
          if (event.type === 'project.updated' && ['arrived', 'elsewhere', 'conflict'].includes(event.payload.project.main?.state ?? 'here')) running.get(event.payload.project.id)?.stop.abort();
          if (event.type === 'project.removed') running.get(event.payload.projectId)?.stop.abort();
        }
        if (events.some(({ type }) => type === 'merge.finished' || type === 'push.changed')) kick();
      });
      tick();
    },
    stop: async () => {
      on = false;
      unsubscribe();
      clearTimeout(timer);
      closing.abort(new OrcError('expired', 'The app was closed'));
      await Promise.all([...running.values()].map(({ done }) => done));
    },
  };
};
