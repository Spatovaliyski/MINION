import { existsSync } from 'node:fs';
import { OrcError, taskAddress, THIS_COMPUTER, type AgentAddress, type DiffPage, type GatesPort, type Id, type MessageView, type Ms, type PictureView, type NewTask, type ProjectRecord, type ReviewFlag, type SessionRecord, type TaskRecord, type Writer } from '@orc/contracts';
import { taskChangedMessage } from '@orc/core';
import { asideOf, type Git } from '@orc/git';
import type { Brain } from '../brain/brain.ts';
import type { Core } from '../core.ts';
import { emitProject, need, needMainProject, needProject } from '../emit.ts';
import type { Handler, Handlers } from '../http/routes.ts';
import type { Notes } from '../memory/notes.ts';
import type { Pictures } from '../pictures/pictures.ts';
import { placesOf, type Elsewhere } from '../places.ts';
import type { Merging } from '../merging/merging.ts';
import type { Pushing } from '../pushing/pushing.ts';
import type { Review } from '../merging/review.ts';
import type { ConfigReader } from '../projects/projectConfig.ts';
import type { Lane } from '../turns/dispatcher.ts';
import type { Runner } from '../turns/runner.ts';
import { createChanges, type PageOptions } from './changes.ts';
import { createClosing, type Closing } from './close.ts';
import { createHolds, releaseHold } from './holds.ts';
import { needChoice, needEffort } from './models.ts';
import { choosePlace, needPlace } from './place.ts';
import { openSession, post } from './post.ts';
import { requireNewest } from './reports.ts';
import { createQuestions, type Questions } from './questions.ts';
import { emitTask, isOver, isOwnersTask, isReviewedByOwner, needTask, newBriefKey, release, requireStricter, step, tellLead } from './steps.ts';
import { quoted } from './text.ts';
import { createTakeBack } from './takeBack.ts';
import { createWindDown, type WindDown } from './windDown.ts';
import { createWorkers } from './worker.ts';
import { createWorkspace } from './workspace.ts';

type By = 'owner' | 'lead';

export interface TaskChange {
  priority?: number | undefined;
  dependsOn?: Id[] | undefined;
  brief?: string | undefined;
  acceptance?: string | undefined;
  /** Null: the usual one of its account. */
  model?: string | null | undefined;
  /** As `model`. */
  effort?: string | null | undefined;
  /** Only the owner chooses this. */
  leadReviews?: boolean | undefined;
  /** Into the backlog or out of it. */
  backlog?: boolean | undefined;
  /** THIS_COMPUTER or a helper of the project. Null: as the project. */
  runsOn?: Id | null | undefined;
}

export interface Tasks {
  lane: Lane;
  create(w: Writer, task: Omit<NewTask, 'id' | 'createdAt'>, at: Ms): Id;
  update(w: Writer, id: Id, change: TaskChange, by: By, at: Ms): void;
  /**
   * After any change of the roles: what the Manager or a role may no longer deal with goes to the owner or gets an answer.
   * `moved`: this role now reports to somebody else, who gets its work in review.
   */
  teamChanged(w: Writer, projectId: Id, moved: string | null, at: Ms): void;
  /** Who reviews the results of a project from now on. Counts at once for every open task without a choice of its own. */
  chooseReviewer(w: Writer, projectId: Id, leadReviews: boolean, at: Ms): void;
  /** Call `halt` after the transaction: it stops the agent. */
  cancel(w: Writer, id: Id, by: By, at: Ms): void;
  halt(id: Id, reason: string): void;
  diff(task: TaskRecord, options: PageOptions): Promise<DiffPage & { flags: ReviewFlag[] }>;
  /** The owner writes to a worker. A task in review goes back to it, so that the message is read before anything is merged. */
  message(input: { projectId: Id; to: AgentAddress; taskId: Id; key: string; body: string; pictures?: PictureView[]; mode: 'now' | 'queue' | 'interrupt' }): MessageView;
  /** The Manager tells a worker a correction or a fact. Call `after` once it is stored. `isAtWork`: it can read it in this turn. */
  messageFromLead(w: Writer, task: TaskRecord, body: string, at: Ms): { isAtWork: boolean; after(): void };
  /** The owner's Stop for a worker. False when it wasn't at work. */
  pause(session: SessionRecord): boolean;
  /** Gives the folder of a task back. Refuses while it is at work, or when something in it can't be stored on its branch. */
  discard(id: Id): Promise<void>;
  questions: Questions;
  review: Review;
  closing: Closing;
  windDown: WindDown;
  handlers: Handlers;
  decideApproval(turnApproval: Handler<'decideApproval'> | undefined): Handler<'decideApproval'>;
  /** Puts right what the last run left half done. Before anything is dispatched. */
  start(): void;
  /** `endTurns` ends the running ones. Resolves when their work is on its branches. */
  stop(endTurns: () => Promise<void>): Promise<void>;
}

export interface TasksParts {
  core: Core;
  runner: Runner;
  git: Git;
  gates: Pick<GatesPort, 'flags'>;
  notes: Notes;
  brain: Pick<Brain, 'lookUp'>;
  pictures: Pick<Pictures, 'keep' | 'sweep' | 'canSeeVideos'>;
  readConfig: ConfigReader;
  merging: Merging;
  pushing: Pick<Pushing, 'allow'>;
  /** Null while no other computer can take a task. */
  elsewhere(): Elsewhere | null;
}

/** Everything about tasks: what the owner and the Manager can do with them, and the workers that do them. */
export const createTasks = ({ core, runner, git, gates, notes, brain, pictures, readConfig, merging, pushing, elsewhere }: TasksParts): Tasks => {
  const { store, clock, newId } = core;
  const holds = createHolds(core);
  const questions = createQuestions(core);
  const { review } = merging;
  const { discarding } = review;
  const windDown = createWindDown();
  const closing = createClosing(core, git, review, questions);
  const changes = createChanges(git, gates, core.log);
  const takeBack = createTakeBack(core, git, merging);
  const workers = createWorkers({
    core,
    runner,
    git,
    gates,
    notes,
    brain,
    canSeeVideos: pictures.canSeeVideos,
    windDown,
    readConfig,
    workspaceOn: placesOf(createWorkspace(core, git), () => elsewhere()?.workspace ?? null),
    elsewhere,
    runChecks: merging.check,
    review,
    conflict: merging.conflict,
  });

  /** Choosing what the project does anyway is no choice of its own, so the task follows the project again. */
  const ownChoice = (w: Writer, projectId: Id, leadReviews: boolean): boolean | null => (leadReviews === needProject(w, projectId).leadReviews ? null : leadReviews);

  /** Makes a change of who reviews, and passes on what is in review with somebody else now. */
  const passReviews = (w: Writer, ids: readonly Id[], change: () => void, at: Ms): void => {
    const before = ids.map(id => isReviewedByOwner(w, needTask(w, id)));
    change();
    ids.forEach((id, index) => {
      const task = needTask(w, id);
      if (isReviewedByOwner(w, task) !== before[index]) review.chosen(w, task, at);
    });
  };

  const create: Tasks['create'] = (w, task, at) => {
    const id = newId();
    const { leadReviews } = task;
    // First, because the database refuses an empty one in words that help nobody.
    if (task.effort !== undefined && task.effort !== null) needEffort(w, task.projectId, task.role, task.effort);
    if (task.runsOn != null) needPlace(w, task.projectId, task.runsOn);
    w.createTask({ id, ...task, ...(leadReviews != null && { leadReviews: ownChoice(w, task.projectId, leadReviews) }), createdAt: at });
    if (task.model) needChoice(w, task.projectId, task.role, task.model);
    emitTask(w, id, at, 'task.created');
    emitProject(w, task.projectId, at);
    return id;
  };

  /** Before the owner tells the worker something new. */
  const requireReader = ({ state }: TaskRecord): void => {
    if (state === 'merging') throw new OrcError('conflict', "This task is being merged, so its worker won't read a message any more.");
  };

  const park = (w: Writer, task: TaskRecord, isIn: boolean, by: By, at: Ms): void => {
    const { id, projectId } = task;
    if (task.state !== 'ready') throw new OrcError('conflict', `This task is ${task.state}. Only one that waits can go into the backlog`);
    w.updateTask(id, { backlog: isIn }, at);
    emitProject(w, projectId, at);
    // Otherwise the Manager would go on counting on it, or never hear that its other tasks are all that was left.
    if (by === 'lead') return;
    const body = isIn ? `The owner put task ${id} into the backlog. It doesn't start until somebody takes it out.` : `The owner took task ${id} out of the backlog. It starts by itself.`;
    const isGoalOver = isIn && !isOwnersTask(w, task) && w.isGoalOver(projectId);
    const over = 'None of your other tasks is open any more. Tell the owner in two or three sentences what is done.';
    tellLead(w, newId, { key: `backlog:${id}:${newId()}`, task, body: [body, ...(isGoalOver ? [over] : [])].join('\n'), badge: 'update', wakes: isGoalOver }, at);
  };

  const update: Tasks['update'] = (w, id, { priority, dependsOn, brief, acceptance, model, effort, leadReviews, backlog, runsOn }, by, at) => {
    const task = needTask(w, id);
    if (isOver(task)) throw new OrcError('conflict', `This task is already ${task.state}`);
    const changed = { ...(brief !== undefined && brief !== task.brief && { brief }), ...(acceptance !== undefined && acceptance !== task.acceptance && { acceptance }) };
    const isChanged = Object.keys(changed).length > 0;
    if (isChanged && by === 'owner') requireReader(task);
    if (dependsOn !== undefined) w.setTaskDependencies(id, dependsOn, at);
    if (model) needChoice(w, task.projectId, task.role, model);
    if (effort !== undefined && effort !== null) needEffort(w, task.projectId, task.role, effort);
    const patch = { ...(priority !== undefined && { priority }), ...changed, ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) };
    if (Object.keys(patch).length > 0) w.updateTask(id, patch, at);
    // A conversation that has begun contains the old text, and nothing else would tell its worker.
    if (isChanged && w.openTaskSession(id)?.providerRef) {
      const body = taskChangedMessage(changed);
      post(w, newId, { key: newBriefKey(newId()), projectId: task.projectId, taskId: id, sender: by, recipient: taskAddress(id), body, wakes: false }, at);
    }
    // As with a message: what was submitted answers the old text.
    if (isChanged && by === 'owner' && task.state === 'review') review.sendBack(w, id, 'owner', at);
    if (leadReviews !== undefined) passReviews(w, [id], () => w.updateTask(id, { leadReviews: ownChoice(w, task.projectId, leadReviews) }, at), at);
    if (runsOn !== undefined) choosePlace(w, id, runsOn, at);
    if (backlog !== undefined && backlog !== task.backlog) park(w, task, backlog, by, at);
    emitTask(w, id, at);
  };

  const cancel: Tasks['cancel'] = (w, id, by, at) => {
    const task = needTask(w, id);
    // With a turn that still runs, the session ends when its work is stored.
    step(w, id, { t: 'cancelled' }, at, { patch: { mayPush: false }, endSession: task.state !== 'running' });
    review.expire(w, id, at);
    questions.close(w, id, 'The task was cancelled', at);
    const all = w.dependents(id).map(other => need(w.task(other), 'task')).filter(other => !isOver(other));
    if (by === 'lead') {
      // Only the owner can change these.
      for (const other of all.filter(task => isOwnersTask(w, task))) {
        const body = `The Manager cancelled task ${id}, and this one waits for it. It can't start like this: change what it waits for, or cancel it. The cancelled task is called:\n${quoted(task.title)}`;
        post(w, newId, { key: `cancelled:${id}:${other.id}`, projectId: task.projectId, taskId: other.id, sender: 'system', recipient: 'owner', body, badge: 'update', wakes: false }, at);
      }
      return;
    }
    const waiting = all.filter(other => !isOwnersTask(w, other)).map(other => other.id);
    const lines = [`The owner cancelled task ${id}, which is called:\n${quoted(task.title)}`];
    if (waiting.length > 0) lines.push(`These tasks depend on it and will never start like this: ${waiting.join(', ')}. Change their dependencies with update_task, or cancel them.`);
    const isBlocking = waiting.length > 0;
    const isGoalOver = !isOwnersTask(w, task) && w.isGoalOver(task.projectId);
    if (isGoalOver) lines.push("None of your tasks was open any more after that. Don't plan the cancelled work again unless the owner asks. Tell the owner in two or three sentences what is done.");
    else if (task.planAfter) lines.push('You wanted to plan the rest after this task. Plan it without its result, or ask the owner.');
    tellLead(w, newId, { key: `cancelled:${id}`, task, body: lines.join('\n'), wakes: isBlocking || isGoalOver || task.planAfter, always: isBlocking || task.planAfter }, at);
  };

  const halt: Tasks['halt'] = (id, reason) => {
    workers.halt(id, reason);
    merging.halt(id);
  };

  const teamChanged: Tasks['teamChanged'] = (w, projectId, moved, at) => {
    questions.teamChanged(w, projectId, at);
    for (const task of w.tasks({ projectId, states: ['review'] })) if (task.role === moved) review.pass(w, task, at);
  };

  const chooseReviewer: Tasks['chooseReviewer'] = (w, projectId, leadReviews, at) => {
    const ids = w.tasks({ projectId }).filter(task => !isOver(task) && task.leadReviews === null).map(({ id }) => id);
    passReviews(w, ids, () => w.updateProject(projectId, { leadReviews }), at);
    // Each task says who reviews it, and no other event follows for those that aren't in review.
    for (const id of ids) emitTask(w, id, at);
  };

  const diff: Tasks['diff'] = async (task, options) => {
    if (task.kind === 'report') throw new OrcError('not_found', 'This task ends in a report and changes nothing. get_task has its report');
    return { ...(await changes.page(need(store.read.project(task.projectId), 'project'), task, options)), flags: task.flags };
  };

  /** Gives the folder back. What is still in it goes to the branch first, and the branch stays. */
  const discard = async (id: Id): Promise<void> => {
    const task = needTask(store.read, id);
    const project: ProjectRecord = needMainProject(store.read, task.projectId);
    // A cancelled one still has its session until its agent has stopped and its work is stored.
    const isStopping = task.state === 'cancelled' && store.read.openTaskSession(id) !== null;
    if (['running', 'verifying', 'merging'].includes(task.state) || isStopping || discarding.has(id)) throw new OrcError('busy', 'This task is being worked on. Stop it first');
    const { worktree } = task;
    if (worktree === null) return;
    // Nothing may start in the folder while it goes away.
    discarding.add(id);
    try {
      const isThere = existsSync(worktree);
      // The app may have ended while it deleted the folder. Its work was stored before that.
      if (isThere || existsSync(asideOf(worktree))) {
        if (isThere) await workers.commit(task);
        const { removed, dirty } = await git.removeWorktree(project.rootPath, worktree);
        if (dirty) throw new OrcError('conflict', 'There is work in this folder that could not be committed, so it was kept');
        if (!removed) throw new OrcError('busy', 'Another program still uses this folder. Close it, then try again');
      }
      store.tx(w => {
        const at = clock();
        // Its approval was for a commit that is no longer the last one.
        if (need(w.task(id), 'task').headSha !== task.headSha) review.expire(w, id, at);
        w.updateTask(id, { worktree: null }, at);
      });
    } finally {
      discarding.delete(id);
      // Also after a failure: the scheduler may have been sent away in the meantime, and this makes it look again.
      store.tx(w => emitTask(w, id, clock()));
    }
  };

  const view = (id: Id) => need(store.read.taskView(id), 'task');

  return {
    lane: {
      ...workers.lane,
      start: (id, accountId, machineId) => {
        // The next pass comes with the event that the folder is gone.
        if (!discarding.has(id)) workers.lane.start(id, accountId, machineId);
      },
    },
    create,
    update,
    teamChanged,
    chooseReviewer,
    cancel,
    halt,
    diff,
    discard,
    message: ({ projectId, to, taskId, key, mode, ...words }) => {
      const task = needTask(store.read, taskId);
      if (task.projectId !== projectId) throw new OrcError('not_found', 'This project has no such task');
      const { message, created } = store.tx(w => {
        const at = clock();
        const earlier = w.messageByKey(key);
        const now = need(w.task(taskId), 'task');
        if (!earlier && isOver(now)) throw new OrcError('conflict', `This task is ${now.state}, so nobody would read the message`);
        if (!earlier) requireReader(now);
        const sent = post(w, newId, { key, projectId, taskId, sender: 'owner', recipient: to, ...words, wakes: true }, at);
        if (sent.message.projectId !== projectId || sent.message.sender !== 'owner' || sent.message.recipient !== to) {
          throw new OrcError('conflict', 'This key was used for another message');
        }
        if (sent.created) {
          for (const hold of w.activeHolds({ taskId }, at)) if (hold.kind === 'owner_paused' && hold.taskId === taskId) releaseHold(w, hold.id, 'owner', at);
          if (now.state === 'review') review.sendBack(w, taskId, 'owner', at);
        }
        return sent;
      });
      const session = store.read.openTaskSession(taskId);
      // Stored first, so the next turn starts with it. A folder that is still being prepared can go on: its turn will read it.
      if (created && session && mode === 'interrupt') runner.stop(session.id, 'Interrupted by a new message from the owner');
      if (created && session && mode === 'now') runner.tell(session.id, message.id);
      return message;
    },
    messageFromLead: (w, task, body, at) => {
      if (task.state !== 'running' && task.state !== 'ready') {
        const instead = task.state === 'review' ? 'It is in review: use request_changes' : task.state === 'needs_owner' ? 'It has stopped: request_changes lets it go on' : 'Nobody works on it now';
        throw new OrcError('conflict', `This task is ${task.state}, so its worker would not read it. ${instead}`);
      }
      const { message } = post(w, newId, { key: `lead-says:${newId()}`, projectId: task.projectId, taskId: task.id, sessionId: openSession(w, task.projectId, 'lead'), sender: 'lead', recipient: taskAddress(task.id), body, wakes: true }, at);
      const session = w.openTaskSession(task.id);
      const isAtWork = session !== null && w.runningTurn(session.id) !== null;
      return { isAtWork, after: () => session && runner.tell(session.id, message.id) };
    },
    // Between two turns of its worker, it is the checks or the merge that can be stopped.
    pause: session => workers.pause(session) || (session.taskId !== null && merging.pause(session.taskId)),
    questions,
    review,
    closing,
    windDown,
    decideApproval: turnApproval => {
      const decide = review.decide(turnApproval);
      // Of every kind: a merge, a push, and what an agent asks for.
      return (request, visitor) => {
        needMainProject(store.read, need(store.read.approval(request.params.id), 'approval').projectId);
        return decide(request, visitor);
      };
    },
    start: () => {
      holds.start();
      workers.recover();
    },
    stop: async endTurns => {
      holds.stop();
      workers.close();
      await endTurns();
      await workers.idle();
    },
    handlers: {
      ...holds.handlers,
      ...questions.handlers,
      createTask: ({ params: { id: projectId }, body: { kind, priority, dependsOn, model, leadReviews, backlog, runsOn, pictures: uploads, video, ...body } }, { arrivedAt }) => {
        needMainProject(store.read, projectId);
        requireStricter(store.read, projectId, leadReviews, arrivedAt);
        const kept = pictures.keep(projectId, uploads, video);
        try {
          const id = store.tx(w =>
            create(w, { projectId, ...body, ...(kind !== undefined && { kind }), ...(priority !== undefined && { priority }), ...(dependsOn !== undefined && { dependsOn }), ...(model !== undefined && { model }), ...(leadReviews !== undefined && { leadReviews }), ...(backlog && { backlog }), ...(runsOn !== undefined && { runsOn }), ...(kept.length > 0 && { pictures: kept }) }, clock()),
          );
          return view(id);
        } finally {
          if (kept.length > 0) pictures.sweep();
        }
      },
      getTask: ({ params: { id } }) => {
        needTask(store.read, id);
        return need(store.read.taskDetail(id), 'task');
      },
      updateTask: ({ params: { id }, body }, { arrivedAt }) => {
        const { projectId } = needTask(store.read, id);
        needMainProject(store.read, projectId);
        requireStricter(store.read, projectId, body.leadReviews, arrivedAt);
        store.tx(w => update(w, id, body, 'owner', clock()));
        return view(id);
      },
      clearTasks: ({ params: { id: projectId }, body: { cleared, taskIds } }) => {
        needMainProject(store.read, projectId);
        return store.tx(w => {
          const at = clock();
          const chosen = taskIds === undefined ? w.tasks({ projectId }).filter(isOver) : taskIds.map(id => needTask(w, id));
          for (const task of chosen) {
            if (task.projectId !== projectId) throw new OrcError('not_found', 'This project has no such task');
            if (!isOver(task)) throw new OrcError('conflict', `This task is ${task.state}, so it stays on the board`);
          }
          const changed = chosen.filter(({ clearedAt }) => (clearedAt !== null) !== cleared);
          for (const { id } of changed) {
            w.updateTask(id, { clearedAt: cleared ? at : null }, at);
            emitTask(w, id, at);
          }
          if (changed.length > 0) emitProject(w, projectId, at);
          return { count: changed.length };
        });
      },
      continueHere: ({ params: { id }, body: { headSha } }) => {
        needMainProject(store.read, needTask(store.read, id).projectId);
        store.tx(w => {
          const at = clock();
          const task = needTask(w, id);
          const isWaiting = ['ready', 'verifying'].includes(task.state) && task.wait.some(({ code }) => code === 'machine_lost' || code === 'machine_offline');
          if (!task.fromHelper || task.headSha === null || !isWaiting) throw new OrcError('conflict', 'This task does not wait for another computer');
          if (task.headSha !== headSha) throw new OrcError('stale', 'There are newer commits than the one you looked at');
          release(w, id, at);
          // Whatever was chosen before: the owner has just said where.
          w.updateTask(id, { fromHelper: false, runsOn: THIS_COMPUTER }, at);
          emitTask(w, id, at);
          tellLead(w, newId, { key: `continued:${id}:${headSha}`, task, body: `The owner has looked at the commits of task ${id} that came from another computer and lets it go on here.`, badge: 'update', wakes: false }, at);
        });
        return view(id);
      },
      away: ({ params: { id }, query: { since } }) => {
        needProject(store.read, id);
        return store.read.away(id, since);
      },
      taskDiff: ({ params: { id }, query }) => diff(needTask(store.read, id), query),
      taskAction: async ({ params: { id }, body }) => {
        needMainProject(store.read, needTask(store.read, id).projectId);
        switch (body.action) {
          case 'approve_merge':
            store.tx(w => review.approve(w, id, body.headSha, clock(), body.push));
            break;
          case 'allow_push':
            await pushing.allow(id, body.allowed);
            break;
          case 'accept_report':
            store.tx(w => void closing.accept(w, id, body.reportId, 'owner', clock()));
            break;
          case 'request_changes':
            store.tx(w => {
              // The words are about what the owner has read.
              if (body.reportId !== undefined) requireNewest(needTask(w, id), body.reportId);
              review.requestChanges(w, id, 'owner', body.message, clock());
            });
            break;
          case 'resolve':
            store.tx(w => {
              const at = clock();
              const { projectId } = needTask(w, id);
              step(w, id, { t: 'owner_answered' }, at, { patch: { lastError: null } });
              const letter = { key: `resolved:${newId()}`, projectId, taskId: id, recipient: taskAddress(id), wakes: true };
              const said = body.message;
              post(w, newId, { ...letter, ...(said === undefined ? { sender: 'system', body: 'The owner has looked at this task and wants you to go on.' } : { sender: 'owner', body: said }) }, at);
            });
            break;
          case 'close': {
            const look = await closing.look(id);
            store.tx(w => void closing.close(w, id, 'owner', look, clock()));
            break;
          }
          case 'cancel':
            store.tx(w => cancel(w, id, 'owner', clock()));
            halt(id, 'The task was cancelled');
            break;
          case 'discard_worktree':
            await discard(id);
            break;
          case 'take_back':
            return view(await takeBack(id));
          case 'retry_merge':
            store.tx(w => merging.retry(w, id, clock()));
            break;
        }
        return view(id);
      },
    },
  };
};
