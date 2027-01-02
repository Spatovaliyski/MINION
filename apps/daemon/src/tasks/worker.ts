import { existsSync } from 'node:fs';
import { buildInstructions, buildPrompt, nudgeMessage, overloadBackoff, systemHandoff, takePictures, transition, turnEndEvent } from '@orc/core';
import {
  APP_NAME,
  OrcError,
  taskAddress,
  type GateDef,
  type GatesPort,
  type Id,
  type Ms,
  type ProjectRecord,
  type Reader,
  type SessionRecord,
  type Sha,
  type TaskEvent,
  type TaskPatch,
  type TaskRecord,
  type TurnRecord,
  type Writer,
} from '@orc/contracts';
import { commitSubject, type Git } from '@orc/git';
import type { Brain, Known } from '../brain/brain.ts';
import type { Core } from '../core.ts';
import { emitSession, need, startsHere } from '../emit.ts';
import { lastText, recoveryOf, turnsInARow } from '../lead/history.ts';
import { describeError } from '../log.ts';
import type { Notes } from '../memory/notes.ts';
import { NotNow, NotThere, type Elsewhere, type PlaceOf } from '../places.ts';
import type { Outcomes } from '../merging/outcomes.ts';
import type { Review } from '../merging/review.ts';
import type { ConfigReader } from '../projects/projectConfig.ts';
import { readRepoRules } from '../projects/repoRules.ts';
import { redact } from '../redact.ts';
import { relationsOf, toolsFor } from '../team/tools.ts';
import { videoFactsOf, type Pictures } from '../pictures/pictures.ts';
import { writeAccess } from '../turns/access.ts';
import type { Lane } from '../turns/dispatcher.ts';
import type { Runner, TurnEnd } from '../turns/runner.ts';
import { createChanges } from './changes.ts';
import { tellConflict, type FoundConflict } from './conflicts.ts';
import { createNewestBase, type Brought } from './newestBase.ts';
import { openHold } from './holds.ts';
import { effortOfTurn, modelOfTurn } from './models.ts';
import { post } from './post.ts';
import { markGiven, reportsToGive } from './reports.ts';
import { emitTask, endTaskSession, isOutdated, isOver, release, setWait, step, tellLead, wakesLead } from './steps.ts';
import { endKey, endOf, tellStopped, type StoredEnd } from './stuck.ts';
import { cut } from './text.ts';
import type { WindDown } from './windDown.ts';
import type { Workspace } from './workspace.ts';

const MAX_ERROR = 5000;

export interface WorkerParts {
  core: Core;
  runner: Runner;
  git: Git;
  gates: Pick<GatesPort, 'flags'>;
  canSeeVideos: Pictures['canSeeVideos'];
  workspaceOn: PlaceOf<Workspace>;
  /** Null while no other computer can take a task. */
  elsewhere(): Elsewhere | null;
  notes: Notes;
  brain: Pick<Brain, 'lookUp'>;
  windDown: WindDown;
  readConfig: ConfigReader;
  runChecks(taskId: Id): Promise<void>;
  review: Pick<Review, 'openReport'>;
  /** Sends a task back that no longer fits the base branch. */
  conflict: Outcomes['conflict'];
}

export interface Workers {
  lane: Lane;
  /** Stops the turn of this task, or what is done to prepare it. False when neither is going on. */
  halt(taskId: Id, reason: string): boolean;
  /** The owner's Stop. The hold comes first: after a crash in between, the agent must not start again. */
  pause(session: SessionRecord): boolean;
  /** Commits what lies in the worktree and stores the new head. The task must not be at work. */
  commit(task: TaskRecord): Promise<void>;
  /** Puts right what the last run of the app left half done. Before anything is dispatched. */
  recover(): void;
  /** No more preparing. Turns are ended by whoever stops the runner. */
  close(): void;
  /** When everything that had begun is stored. */
  idle(): Promise<void>;
}

/** What becomes of the files after a turn. */
interface Committed {
  /** Null while the branch has no commit of its own. */
  headSha: Sha | null;
  /** Where the task starts from now. It moves when the branch only follows the base branch. */
  baseSha: Sha | null;
  /** What the worker has to put right first, such as another branch that it switched to. */
  problem: string | null;
}

// Two facts that a turn's own row has no place for. Kept with the results of tool calls, which are
// just as much what a session has already done.
const storedKey = (turnId: Id): string => `turn:${turnId}:stored`;

const aboutOf = ({ title, brief, acceptance }: TaskRecord): string => `${title}\n${brief}\n${acceptance}`;

/** A worker's side of a turn: its folder, session and prompt, and what follows from an outcome. */
export const createWorkers = (parts: WorkerParts): Workers => {
  const { core, runner, git, workspaceOn, elsewhere, notes, brain, canSeeVideos, windDown, readConfig, runChecks, review, conflict: giveConflict } = parts;
  const { store, clock, newId, log } = core;
  const changes = createChanges(git, parts.gates, log);
  const newestBase = createNewestBase(core, git);
  const preparing = new Map<Id, AbortController>();
  const closing = new AbortController();
  const jobs = new Set<Promise<void>>();

  const track = (job: Promise<void>): void => {
    const tracked = job.finally(() => jobs.delete(tracked));
    jobs.add(tracked);
  };

  const isStored = (read: Reader, turn: TurnRecord): boolean => read.toolCallResult(turn.sessionId, storedKey(turn.id)) !== null;

  const stuck = (w: Writer, task: TaskRecord, key: string, reason: string, at: Ms, isForWorker = true): void =>
    tellStopped(w, newId, { key, task, reason, isForWorker }, at);

  /** Why this event sends the task to the owner, for its card. Null when it doesn't. */
  const whyStuck = (task: TaskRecord, event: TaskEvent, reason: string | null): string | null => {
    const result = transition(task, event);
    if (!result.ok || result.next.state !== 'needs_owner') return null;
    if (event.t === 'turn_interrupted') return `Interrupted ${result.next.interruptions} times in a row. The last time: ${reason ?? 'no reason was given'}`;
    return reason ?? 'Its worker ended two turns in a row without a result or a question';
  };

  /** What the next session starts from. Keeps what the agent recorded and adds what the app knows. */
  const writeHandoff = (w: Writer, task: TaskRecord, sessionId: Id, facts: Awaited<ReturnType<typeof changes.facts>>, why: string, at: Ms): void => {
    const handoff = systemHandoff({
      goal: `${task.title}\n\n${task.brief}`,
      earlier: w.task(task.id)?.handoff ?? null,
      ...facts,
      gateRuns: w.gateRuns({ taskId: task.id }),
      headSha: task.headSha,
      openQuestions: w.openQuestions({ sessionId }).map(question => question.body),
      lastText: lastText(w, sessionId),
      why,
      at,
    });
    w.updateTask(task.id, { handoff }, at);
    w.emit({ type: 'task.handoff', payload: { taskId: task.id, by: 'system' }, projectId: task.projectId, at });
  };

  // Before a turn ---------------------------------------------------------

  const start: Lane['start'] = (taskId, accountId, machineId) => {
    store.tx(w => {
      const at = clock();
      const task = need(w.task(taskId), 'task');
      const open = w.openTaskSession(taskId);
      if (open && open.accountId !== accountId) endTaskSession(w, taskId, at);
      // Together with the state: the scheduler counts a task on the account of its open session.
      if (open?.accountId !== accountId) {
        const id = newId();
        w.createSession({ id, projectId: task.projectId, taskId, role: task.role, accountId, title: task.title, createdAt: at });
        emitSession(w, id, at, 'session.created');
      }
      step(w, taskId, { t: 'dispatched' }, at, { patch: { notBefore: null, progressNote: null, machineId } });
      if (machineId === null) return;
      const there = elsewhere();
      if (!there) throw new NotThere('lost');
      there.given(w, need(w.task(taskId), 'task'), task.machineId === null, at);
    });
    const stop = new AbortController();
    preparing.set(taskId, stop);
    track(prepare(taskId, stop.signal).finally(() => preparing.delete(taskId)));
  };

  const prepareFolder = async (workspace: Workspace, project: ProjectRecord, taskId: Id, signal: AbortSignal): Promise<{ cwd: string; gates: GateDef[] }> => {
    const { config, error } = await readConfig(project);
    if (!config) throw new OrcError('invalid', error ?? 'The configuration of the project cannot be read');
    return { cwd: await workspace.prepare(project, taskId, config, signal), gates: config.gates };
  };

  /** The files take minutes, so this is outside any transaction, and other agents go on meanwhile. */
  const prepare = async (taskId: Id, signal: AbortSignal): Promise<void> => {
    try {
      const task = need(store.read.task(taskId), 'task');
      const project = need(store.read.project(task.projectId), 'project');
      const workspace = workspaceOn(task.machineId);
      const { cwd, gates } = task.kind === 'report' ? { cwd: await workspace.forReading(project, taskId, signal), gates: [] } : await prepareFolder(workspace, project, taskId, signal);
      await freshen(project, taskId);
      const repoRules = await readRepoRules(git, project);
      const isNew = need(store.read.openTaskSession(taskId), 'session').providerRef === null;
      // Only a handoff needs them, and nothing can add a commit to them meanwhile.
      const facts = isNew ? await changes.facts(project, need(store.read.task(taskId), 'task')) : { commits: [], files: [] };
      const known = isNew ? await brain.lookUp(project.id, aboutOf(task)) : { model: null, hits: [] };
      signal.throwIfAborted();

      const launch = store.tx(w => {
        const at = clock();
        const now = need(w.task(taskId), 'task');
        // Something that came while the folder was made, such as the owner starting to test, or a move to another main.
        if (now.state !== 'running' || w.activeHolds({ taskId }, at).length > 0 || !startsHere(w, now.projectId)) return null;
        return begin(w, now, cwd, { gates, repoRules, facts, known }, at);
      });
      if (launch) launch();
      else giveBack(taskId);
    } catch (error) {
      if (error instanceof NotThere) goneBefore(taskId, error);
      else if (signal.aborted) giveBack(taskId);
      else setupFailed(taskId, error);
    }
  };

  /** Before each turn that goes on with a task. What conflicts is then part of a turn that runs anyway. */
  const freshen = async (project: ProjectRecord, taskId: Id): Promise<void> => {
    const brought = await newestBase.bring(project, taskId);
    if (brought === null) return;
    const before = need(store.read.task(taskId), 'task');
    if (brought.kind === 'conflict') {
      const { conflict } = brought;
      store.tx(w => {
        const at = clock();
        w.updateTask(taskId, { conflict: { ...conflict, at }, bringing: null }, at);
        tellConflict(w, newId, before, project.baseBranch, conflict, at);
        emitTask(w, taskId, at);
      });
      return;
    }
    const { sha, baseSha } = brought;
    // Without commits of its own, the branch only follows.
    const headSha = sha === baseSha ? null : sha;
    store.tx(w => w.updateTask(taskId, { headSha, baseSha, bringing: null }, clock()));
  };

  const begin = (
    w: Writer,
    task: TaskRecord,
    cwd: string,
    found: { gates: GateDef[]; repoRules: Awaited<ReturnType<typeof readRepoRules>>; facts: Awaited<ReturnType<typeof changes.facts>>; known: Known },
    at: Ms,
  ): (() => void) => {
    const project = need(w.project(task.projectId), 'project');
    const role = need(w.role(task.projectId, task.role), 'role');
    const session = need(w.openTaskSession(task.id), 'session');
    const model = modelOfTurn(w, role, session.accountId, task.model);
    const isNew = session.providerRef === null;
    const earlier = isNew ? need(w.taskDetail(task.id), 'task').sessions.findLast(({ id }) => id !== session.id) : undefined;
    const recovery = recoveryOf(w, session.id) ?? (earlier ? recoveryOf(w, earlier.id) : null);
    if (earlier) {
      const ended = w.lastTurn(earlier.id)?.endedAt ?? 0;
      const isFresh = task.handoff?.by === 'system' && task.handoff.at >= ended;
      if (!isFresh) writeHandoff(w, task, earlier.id, found.facts, recovery?.reason ?? 'The work moved to another session', at);
    }
    const waiting = w.pendingMessages(task.projectId, taskAddress(task.id));
    const attached = w.pictures([task.id, ...waiting.map(message => message.id)]);
    const { attach, lost, task: taskPictures, messages } = takePictures(
      session.id,
      attached.filter(({ taskId }) => taskId === task.id),
      waiting.map(message => ({ message, pictures: attached.filter(({ messageId }) => messageId === message.id) })),
    );
    const relations = relationsOf(role, w.roles(task.projectId));
    const reports = reportsToGive(w, task, session);
    const launch = runner.begin(w, {
      sessionId: session.id,
      prompt: buildPrompt({
        role: 'worker',
        kind: task.kind,
        start: isNew
          ? {
              task,
              gates: found.gates,
              handoff: need(w.task(task.id), 'task').handoff,
              refused: task.submission?.report ?? null,
              context: notes.contextFor(w, task.projectId, aboutOf(task), found.known, at, { isElsewhere: task.machineId !== null }),
            }
          : null,
        reports,
        recovery,
        messages,
        taskPictures,
        videos: videoFactsOf(w, attach),
        // On a linked computer its tools answer with text alone.
        canSeeVideos: canSeeVideos() && task.machineId === null,
      }),
      messageIds: messages.map(message => message.id),
      pictures: attach,
      lostPictures: lost,
      instructions: buildInstructions({
        role: 'worker',
        kind: task.kind,
        projectName: project.name,
        tools: toolsFor('worker', relations.contacts),
        relations,
        roleName: role.name,
        roleTitle: role.title,
        roleInstructions: role.instructions,
        projectRules: project.rules,
        repoRules: found.repoRules,
        hasTodo: project.agentTodos,
      }),
      cwd,
      // Whatever the role or the project allows: a report never changes the owner's own folder.
      ...(task.kind === 'report' ? { access: 'read' as const } : writeAccess(project.approvalMode)),
      model,
      effort: effortOfTurn(w, role, session.accountId, model, task.effort),
      onEnd,
    });
    const turnId = need(w.runningTurn(session.id), 'turn').id;
    markGiven(w, session.id, turnId, reports);
    windDown.began(w, { turnId, accountId: session.accountId, model }, at);
    return launch;
  };

  /** The preparation was stopped on purpose. A hold decides whether the task starts again. */
  const giveBack = (taskId: Id): void => {
    store.tx(w => {
      const at = clock();
      if (need(w.task(taskId), 'task').state === 'running') step(w, taskId, { t: 'turn_interrupted', asked: true }, at);
      else endTaskSession(w, taskId, at);
    });
  };

  /** The helper didn't take the task, or went away before the turn could begin. Nothing is lost, so nobody has to hear of it. */
  const goneBefore = (taskId: Id, { why }: NotThere): void => {
    const staysThere = why === 'refused' && !elsewhere()?.isFirst(taskId);
    store.tx(w => {
      const at = clock();
      if (need(w.task(taskId), 'task').state === 'running') step(w, taskId, { t: 'turn_interrupted', asked: true }, at);
      else endTaskSession(w, taskId, at);
      if (!staysThere) release(w, taskId, at);
    });
  };

  /** For the Manager, and in the history of the task, which agents on other computers read too: no name. */
  const goneMessage = ({ id, fromHelper }: TaskRecord): string =>
    [
      `The other computer that worked on task ${id} is gone, or does no such work any more. What it had not handed over when it went is not here, so the task starts again from what is.`,
      fromHelper
        ? 'Its branch has commits from there that nobody has approved. They may not run on this computer, so the task waits for a computer that may go on with them, or until the owner chooses "Go on here".'
        : 'It is back in the queue.',
    ].join(' ');
  /** The turn is over, and its work is on a computer that nobody waits for any more. */
  const goneAfter = (w: Writer, task: TaskRecord, turn: TurnRecord, facts: Awaited<ReturnType<typeof changes.facts>>, at: Ms): void => {
    if (task.state === 'running') {
      writeHandoff(w, task, turn.sessionId, facts, 'The computer that worked on it is gone. What it had not handed over is lost', at);
      step(w, task.id, { t: 'turn_interrupted', asked: true }, at);
      tellLead(w, newId, { key: `gone:${turn.id}`, task, body: goneMessage(task), badge: 'update', wakes: false }, at);
    }
    endTaskSession(w, task.id, at);
    release(w, task.id, at);
  };

  const setupFailed = (taskId: Id, error: unknown): void => {
    // What is expected has a text for people. Anything else is a fault of the app and belongs in its log.
    if (!(error instanceof OrcError)) log('error', 'The folder of a task could not be prepared', { taskId, ...describeError(error) });
    const reason = redact(error instanceof OrcError ? error.message : 'The folder of this task could not be prepared. The log of the app has the details');
    store.tx(w => {
      const at = clock();
      const task = need(w.task(taskId), 'task');
      if (task.state !== 'running') return endTaskSession(w, taskId, at);
      const lastError = cut(reason, MAX_ERROR);
      step(w, taskId, { t: 'setup_failed' }, at, { patch: { lastError } });
      stuck(w, task, `setup-failed:${newId()}`, lastError, at, false);
    });
  };

  // After a turn ----------------------------------------------------------

  const onEnd = (w: Writer, { turnId, session, stoppedBy, retryAfterMs }: TurnEnd): void => {
    w.saveToolCall(session.id, endKey(turnId), { stoppedBy, retryAfterMs } satisfies StoredEnd);
    // Runs when the transaction around this has been stored.
    track(Promise.resolve().then(() => finish(turnId)));
  };

  const finish = async (turnId: Id): Promise<void> => {
    try {
      await settle(turnId);
    } catch (error) {
      log('error', 'The end of a turn could not be worked out', { turnId, ...describeError(error) });
    }
  };

  /** A worker may take its commits back and go to the latest base branch, or the owner has merged them by hand. */
  const isOnBase = async ({ rootPath, baseBranch }: ProjectRecord, sha: Sha): Promise<boolean> =>
    git.isAncestor(rootPath, sha, await git.head(rootPath, baseBranch));

  /** Where the task starts from now: whoever brought the base branch in, what came with it is not its work. */
  const startOf = async ({ rootPath, baseBranch }: ProjectRecord, { baseSha }: TaskRecord, headSha: Sha): Promise<Sha | null> => {
    const met = await git.mergeBase(rootPath, await git.head(rootPath, baseBranch), headSha);
    return met !== null && met !== baseSha && baseSha !== null && (await git.isAncestor(rootPath, baseSha, met)) ? met : baseSha;
  };

  const commitWork = async (project: ProjectRecord, task: TaskRecord, message: string): Promise<Committed> => {
    await newestBase.undo(task);
    const stored = await workspaceOn(task.machineId).commit(project, task, message, closing.signal);
    if (stored === null) return { headSha: task.headSha, baseSha: task.baseSha, problem: null };
    const { headSha, problem } = stored;
    if (headSha === task.baseSha) return { headSha: null, baseSha: headSha, problem };
    // The commits of a merged task are on the base branch too, and they stay its own.
    if (isOver(task)) return { headSha, baseSha: task.baseSha, problem };
    if (await isOnBase(project, headSha)) return { headSha: null, baseSha: headSha, problem };
    return { headSha, baseSha: await startOf(project, task, headSha), problem };
  };

  const messageOf = (read: Reader, { id, projectId, title, role, submission }: TaskRecord, turnId: Id | null): string => {
    const subject = commitSubject(id, title);
    const said = submission !== null && submission.turnId === turnId ? `${submission.summary.trim()}\n\n` : '';
    return `${subject}\n\n${said}Task: ${id}\nRole: ${read.role(projectId, role)?.title ?? role}\n`;
  };

  /** Broken configuration must not lose the work. The checks say what is wrong with it. */
  const flagsOf = async (project: ProjectRecord, task: TaskRecord, { headSha, baseSha }: Pick<Committed, 'headSha' | 'baseSha'>): Promise<TaskRecord['flags']> => {
    if (headSha === null) return [];
    if (headSha === task.headSha || baseSha === null) return task.flags;
    const { config } = await readConfig(project);
    return config ? changes.flags(project, baseSha, headSha, config) : [];
  };

  /**
   * First the files, then the state: whatever the turn led to, its work is on the branch before
   * anybody acts on it. Can be repeated, and is, when the app was stopped on the way.
   */
  const settle = async (turnId: Id): Promise<void> => {
    const { read } = store;
    const turn = read.turn(turnId);
    if (!turn || turn.state === 'running' || isStored(read, turn)) return;
    const session = need(read.session(turn.sessionId), 'session');
    const taskId = session.taskId as Id;
    const before = need(read.task(taskId), 'task');
    const project = need(read.project(before.projectId), 'project');
    const isSubmitted = before.submission?.turnId === turnId;
    const endsSession = turn.errorKind === 'context_full' || turn.errorKind === 'session_lost';

    let work: Committed & { flags: TaskRecord['flags'] };
    let brought: Brought | null = null;
    let facts: Awaited<ReturnType<typeof changes.facts>> = { commits: [], files: [] };
    /** Not the worker's fault, and nothing it could do about it. */
    let lost: string | null = null;
    /** The computer with the work is. What the turn has handed in, such as a report, is here. */
    let isGone = false;
    try {
      let committed = await commitWork(project, before, messageOf(read, before, turnId));
      // Before anything is spent on checks and a review of work that no longer fits.
      if (isSubmitted && turn.state === 'ok' && before.state === 'running' && committed.headSha !== null && committed.problem === null) {
        brought = await newestBase.bring(project, taskId);
        if (brought?.kind === 'merged') committed = { headSha: brought.sha, baseSha: brought.baseSha, problem: null };
      }
      work = { ...committed, flags: await flagsOf(project, before, committed) };
      if (turn.state === 'limit' || endsSession) facts = await changes.facts(project, { ...before, ...committed });
    } catch (error) {
      // The turn stays as it is, and the next start of the app goes on from here.
      if (error instanceof NotNow) return;
      const isHandedIn = before.kind === 'report' && isSubmitted && turn.state === 'ok';
      if (error instanceof NotThere) isGone = !isHandedIn;
      else {
        log('error', 'The work of a turn could not be committed', { taskId, ...describeError(error) });
        const why = error instanceof OrcError ? error.message : 'The log of the app has the details';
        const where = before.machineId === null ? `in ${before.worktree}` : 'on the computer that worked on it';
        lost = redact(`The app could not store the work of the last turn. The files are still ${where}. ${why}`);
      }
      if (isGone) facts = await changes.facts(project, before).catch(() => facts);
      work = { headSha: before.headSha, baseSha: before.baseSha, problem: null, flags: before.flags };
    }

    windDown.ended(turnId);
    const mustCheck = store.tx(w => {
      const at = clock();
      const task = need(w.task(taskId), 'task');
      w.saveToolCall(session.id, storedKey(turnId), null);
      if (isGone) {
        goneAfter(w, task, turn, facts, at);
        return false;
      }
      const found: TaskPatch = { headSha: work.headSha, baseSha: work.baseSha, flags: work.flags, bringing: null };
      const conflict = brought?.kind === 'conflict' ? brought.conflict : null;
      if (task.state !== 'running') {
        // Cancelled while the agent worked. What it did is kept on the branch.
        w.updateTask(taskId, { ...found, ...(conflict && { conflict: { ...conflict, at } }) }, at);
        endTaskSession(w, taskId, at);
        emitTask(w, taskId, at);
        return false;
      }
      if (turn.state === 'limit' || endsSession) writeHandoff(w, { ...task, headSha: work.headSha }, session.id, facts, turn.reason ?? turn.state, at);
      return move(w, task, { turn, session, work: { ...found, problem: work.problem }, conflict, baseBranch: project.baseBranch, lost, isSubmitted, endsSession }, at);
    });
    if (mustCheck) await runChecks(taskId);
  };

  /** The state that follows from a turn. True when the task has to be checked next. */
  const move = (
    w: Writer,
    task: TaskRecord,
    end: {
      turn: TurnRecord;
      session: SessionRecord;
      work: TaskPatch & { problem: string | null };
      /** Of what it handed in, with the newest base branch. */
      conflict: FoundConflict | null;
      baseBranch: string;
      lost: string | null;
      isSubmitted: boolean;
      endsSession: boolean;
    },
    at: Ms,
  ): boolean => {
    const { turn, session, isSubmitted, endsSession } = end;
    const { problem, ...work } = end.work;
    const { stoppedBy, retryAfterMs } = endOf(w, turn);
    // Only the owner can say whether such an agent goes on.
    const lost = end.lost ?? (stoppedBy === 'danger' ? turn.reason : null);
    if (lost !== null) {
      step(w, task.id, { t: 'setup_failed' }, at, { patch: { ...work, lastError: cut(lost, MAX_ERROR) }, endSession: endsSession });
      stuck(w, task, `lost:${turn.id}`, lost, at, stoppedBy !== 'danger');
      return false;
    }
    const outcome = turn.state as TurnEnd['outcome'];
    let event: TaskEvent = turnEndEvent({
      outcome,
      errorKind: turn.errorKind,
      asked: w.turnQuestions(turn.id).length > 0,
      submitted: isSubmitted,
      kind: task.kind,
      stopAsked: stoppedBy !== null,
    });
    // Not what the worker meant to hand in, so nobody should review it.
    if (event.t === 'submitted' && problem !== null) event = { t: 'turn_ended_without_result' };
    // The owner wrote, or its task changed, while it worked. Its next turn reads that, and only then there is a result to check.
    if ((event.t === 'submitted' || event.t === 'reported') && isOutdated(w, task)) event = { t: 'submitted_unread' };

    if (end.conflict !== null) {
      if (event.t === 'submitted') {
        giveConflict(w, task, end.baseBranch, end.conflict, at, work);
        return false;
      }
      // Its next turn finds the open merge, whatever else it is about.
      w.updateTask(task.id, { conflict: { ...end.conflict, at } }, at);
      tellConflict(w, newId, task, end.baseBranch, end.conflict, at);
    }

    const why = whyStuck(task, event, turn.reason ?? problem);
    const patch: TaskPatch = { ...work, lastError: why ?? (outcome === 'error' ? turn.reason : problem) };
    if (event.t === 'turn_error' && event.kind === 'overloaded') {
      const earlier = turnsInARow(w, session.id, ({ errorKind }) => errorKind === 'overloaded') - 1;
      patch.notBefore = overloadBackoff({ earlier: Math.max(0, earlier), retryAfterMs, random: Math.random(), now: at });
    }
    const effects = step(w, task.id, event, at, { patch, endSession: endsSession });

    if (event.t === 'reported') review.openReport(w, task.id, at);
    if (problem !== null || event.t === 'turn_ended_without_result') {
      const body = problem === null ? nudgeMessage() : `${problem}. Your files are as you left them. Put this right, then go on or submit again.`;
      const { projectId, id: taskId } = task;
      post(w, newId, { key: `turn:${turn.id}:nudge`, projectId, taskId, sender: 'system', recipient: taskAddress(taskId), body, wakes: true }, at);
    }
    if (why !== null && wakesLead(effects)) stuck(w, task, `stuck:${turn.id}`, why, at);
    return effects.some(effect => effect.e === 'run_gates');
  };

  // -----------------------------------------------------------------------

  const halt: Workers['halt'] = (taskId, reason) => {
    const session = store.read.openTaskSession(taskId);
    const preparation = preparing.get(taskId);
    preparation?.abort(new OrcError('expired', reason));
    return (session !== null && runner.stop(session.id, reason)) || preparation !== undefined;
  };

  return {
    lane: {
      start,
      wait: ({ id, reasons, until }) => {
        store.tx(w => setWait(w, id, reasons, until, clock()));
      },
    },
    halt,
    pause: session => {
      const { taskId, projectId } = session;
      if (taskId === null || (!store.read.runningTurn(session.id) && !preparing.has(taskId))) return false;
      store.tx(w => {
        const at = clock();
        if (w.activeHolds({ taskId }, at).some(hold => hold.taskId === taskId && hold.kind === 'owner_paused')) return;
        openHold(w, { id: newId(), projectId, taskId, questionId: null, kind: 'owner_paused', createdBy: 'owner', reason: 'Stopped by you', expiresAt: null, createdAt: at });
      });
      return halt(taskId, 'Stopped by the owner');
    },
    commit: async task => {
      const project = need(store.read.project(task.projectId), 'project');
      const { worktree, conflict } = task;
      // Nobody will resolve it any more, and its markers are not the work.
      if (isOver(task) && conflict !== null && worktree !== null && existsSync(worktree) && (await git.isMerging(worktree))) await git.undoMerge(worktree, conflict.baseSha);
      const { headSha, baseSha, problem } = await commitWork(project, task, messageOf(store.read, task, null));
      if (problem !== null) throw new OrcError('rule_broken', problem);
      if (headSha === task.headSha && baseSha === task.baseSha) return;
      const flags = await flagsOf(project, task, { headSha, baseSha });
      store.tx(w => w.updateTask(task.id, { headSha, baseSha, flags }, clock()));
    },
    recover: () => {
      for (const { id, state } of store.read.tasks({ states: ['running', 'verifying', 'cancelled'] })) {
        if (state === 'verifying') {
          track(runChecks(id).catch((error: unknown) => log('error', 'A task could not be checked', { taskId: id, ...describeError(error) })));
          continue;
        }
        const session = store.read.openTaskSession(id);
        if (state === 'cancelled' && !session) continue;
        const turn = session && store.read.lastTurn(session.id);
        // A turn that has ended but isn't stored: its files may not even be committed.
        if (turn && !isStored(store.read, turn)) track(finish(turn.id));
        // Otherwise only the folder was being prepared. All of that can be done again.
        else {
          const again = (): void => store.tx(w => {
            const at = clock();
            const task = need(w.task(id), 'task');
            if (isOver(task)) return endTaskSession(w, id, at);
            const event: TaskEvent = { t: 'turn_interrupted', asked: false };
            const lastError = whyStuck(task, event, `${APP_NAME} was stopped while the task was being prepared`);
            const effects = step(w, id, event, at, { patch: { lastError } });
            if (lastError !== null && wakesLead(effects)) stuck(w, task, `stuck:${newId()}`, lastError, at);
          });
          const task = need(store.read.task(id), 'task');
          if (task.bringing === null) again();
          // Before anybody can work in the folder, because it takes the files back.
          else track(newestBase.undo(task).catch((error: unknown) => log('error', 'Half a merge could not be undone', { taskId: id, ...describeError(error) })).then(again));
        }
      }
    },
    close: () => {
      closing.abort();
      for (const stop of preparing.values()) stop.abort(new OrcError('expired', 'The app was closed'));
    },
    idle: async () => {
      while (jobs.size > 0) await Promise.all(jobs);
    },
  };
};
