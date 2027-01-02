import { mergeApprover } from '@orc/core';
import { watchDue } from '../due.ts';
import { FRESH_REVIEW_MS, MAX_CORRECTIVE_PASSES, MAX_LEAD_FREES, OrcError, REVIEW_KEY, REVIEWER_ROLE, roleAddress, taskAddress, type ApprovalRecord, type EventType, type Id, type MergeYes, type MessageRecord, type Ms, type ProjectConfig, type PushChoice, type Reader, type Sha, type TaskRecord, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need, needMainProject, needProject } from '../emit.ts';
import type { Handler } from '../http/routes.ts';
import { openSession, post } from '../tasks/post.ts';
import { quoted } from '../tasks/text.ts';
import { emitTask, hasUnread, isOutdated, isReviewedByOwner, needTask, step, tellLead, withdrawReview } from '../tasks/steps.ts';
import { nextFree, wasStoppedForDanger, tellStopped } from '../tasks/stuck.ts';
import { freshMessage, gateLine, inShort, reportMessage, reviewMessage, titled, unchangedMessage } from './texts.ts';

export interface Review {
  /**
   * After the gates: asks for a fresh review, or the owner for the merge when they review it themselves, or
   * starts the merge when nobody has to agree any more. With an unread message of the owner, the task goes back to
   * its worker instead. `task` as it is now, in `review`.
   */
  open(w: Writer, taskId: Id, config: ProjectConfig, at: Ms): void;
  /** The same for a task without a commit, whoever may approve merges here. `task` as it is now, in `review`. */
  openUnchanged(w: Writer, taskId: Id, at: Ms): void;
  /** The same for a report that was handed in. */
  openReport(w: Writer, taskId: Id, at: Ms): void;
  /**
   * The Manager is content with this commit. `merging`: that was enough, or the owner had already
   * agreed. `owner`: the owner was asked. `rule_broken` for a commit that the owner declined.
   */
  recommend(w: Writer, task: TaskRecord, headSha: Sha, note: string, at: Ms): 'merging' | 'owner';
  /** Its role reports to somebody else from now on, who is asked for the review. `task` in review. */
  pass(w: Writer, task: TaskRecord, at: Ms): void;
  /** The owner has just chosen who reviews it, the Manager or the owner. `task` as it is now, in any state. */
  chosen(w: Writer, task: TaskRecord, at: Ms): void;
  /** `change` is about what decides who has to agree. Everybody in review whose answer comes from somebody else now is asked anew. */
  around(w: Writer, projectId: Id, change: () => void, at: Ms): void;
  /** The owner's yes to a commit that the app made because they wanted it. It waits for its checks still. */
  agree(w: Writer, task: TaskRecord, headSha: Sha, at: Ms): void;
  /** The owner's yes for exactly this commit. `push`: with "Approve and push", what they saw waiting. It is kept with the approval. */
  approve(w: Writer, taskId: Id, headSha: Sha, at: Ms, push?: PushChoice): void;
  /** While it is being merged: the owner has to agree after all. */
  ask(w: Writer, task: TaskRecord, headSha: Sha, at: Ms): void;
  /**
   * Back to the worker, whose message about it the caller stores in the same transaction. Uses a corrective
   * pass when the Manager asks. Returns whether the task goes back.
   */
  sendBack(w: Writer, taskId: Id, by: 'lead' | 'owner', at: Ms): boolean;
  /** `sendBack` with the message. */
  requestChanges(w: Writer, taskId: Id, by: 'lead' | 'owner', text: string, at: Ms): boolean;
  /** The Manager has a task go on that had stopped. Returns how often it can do that again. `rule_broken` when it is up to the owner. */
  free(w: Writer, taskId: Id, text: string, at: Ms): number;
  /**
   * The fresh review that was given this to read, see REVIEWER_ROLE. It stands in for the owner when a change touches what
   * the checks run with, and for the Manager about any other, so that the chat of the Manager never fills up with changes.
   */
  fresh: {
    /** Whether one has said yes to this commit in place of the owner. */
    isGood(read: Reader, taskId: Id, headSha: Sha): boolean;
    /** Whether somebody still waits for its verdict. */
    isOpen(read: Reader, letter: MessageRecord): boolean;
    /** `turnId`: of the turn that says it, which also decides what it is about. Returns what follows, for the agent. */
    verdict(w: Writer, turnId: Id, verdict: 'good' | 'fix' | 'unsure', reason: string, at: Ms): Record<string, unknown>;
    /** It brought none, so whoever it stood in for is asked. `stopped`: by the owner, who then decides in any case. */
    giveUp(w: Writer, letter: MessageRecord, why: string, at: Ms, stopped?: boolean): void;
    /** What this turn may leave unread: the commit of its task that was approved before it conflicted. Null: it has to read all. */
    readBefore(read: Reader, turnId: Id): Sha | null;
  };
  /** Asks the owner when a fresh review in their place takes too long. The Manager would wait for the same accounts. Returns what stops it. */
  watch(): () => void;
  /** For commits that are no longer the result of the task. */
  expire(w: Writer, taskId: Id, at: Ms): void;
  /** Tasks whose folder is being given back. What is still in it may become a new commit, so no merge can start meanwhile. */
  readonly discarding: Set<Id>;
  /** Merge approvals belong to a task and not to a running turn, so they are decided here. */
  decide(turnApproval: Handler<'decideApproval'> | undefined): Handler<'decideApproval'>;
}

/** For whom a fresh review decides. A yes for the Manager is never one for the owner. */
type For = 'owner' | 'lead';
/** `FRESH_KEY`, the id of the task, its commit, for whom, and an id: the key of what a fresh review is asked. */
const FRESH_KEY = 'fresh-review:';
const freshHead = ({ idempotencyKey }: MessageRecord): string | undefined => (idempotencyKey.startsWith(FRESH_KEY) ? idempotencyKey.split(':')[2] : undefined);
const freshFor = ({ idempotencyKey }: MessageRecord): For => (idempotencyKey.split(':')[3] === 'owner' ? 'owner' : 'lead');
const isLetterOf = (letter: MessageRecord, task: TaskRecord, who: For | null): boolean => letter.taskId === task.id && freshHead(letter) === task.headSha && freshFor(letter) === who;
const REVIEWER = roleAddress(REVIEWER_ROLE);
/** After one of these, a task can wait for a fresh review. */
const REVIEW_EVENTS: ReadonlySet<EventType> = new Set<EventType>(['task.state', 'project.updated']);

const NO_LONGER = 'This request can no longer be answered';
/** Read by the owner and by the Manager. */
const DECLINED = 'The merge was declined';

const requireHead = (task: TaskRecord, headSha: Sha): void => {
  if (task.headSha === null) throw new OrcError('rule_broken', 'This task changed nothing, so there is no commit to approve or merge. Close it instead (close_task)');
  if (task.headSha !== headSha) throw new OrcError('stale', 'There is a newer commit than the one you reviewed. Look at the changes again', { headSha: task.headSha });
};
const requireReview = (task: TaskRecord, headSha: Sha): void => {
  if (task.kind === 'report') throw new OrcError('rule_broken', 'This task ends in a report, so there is nothing to merge. Read its report and accept that');
  if (task.state !== 'review') throw new OrcError('illegal_transition', 'Only a task in review can be approved');
  requireHead(task, headSha);
};

export const createReview = ({ store, clock, newId, log }: Core): Review => {
  const pending = (w: Writer, taskId: Id): ApprovalRecord[] => w.pendingApprovals({ taskId }).filter(({ detail }) => detail.kind === 'merge');

  const resolve = (w: Writer, { id, projectId }: ApprovalRecord, status: 'allowed' | 'denied' | 'expired', at: Ms): void => {
    if (!w.resolveApproval(id, status, at)) throw new OrcError('expired', NO_LONGER);
    w.emit({ type: 'approval.resolved', payload: { approvalId: id, status }, projectId, at });
  };
  const expire: Review['expire'] = (w, taskId, at) => {
    for (const approval of pending(w, taskId)) resolve(w, approval, 'expired', at);
  };

  /** The open request for this commit, or a new one. Requests for other commits are out of date. */
  const requestFor = (w: Writer, task: TaskRecord, headSha: Sha, recommendation: string | null, at: Ms): ApprovalRecord => {
    const same = pending(w, task.id).find(({ detail }) => detail.kind === 'merge' && detail.headSha === headSha);
    if (same) return same;
    expire(w, task.id, at);
    const id = newId();
    const { projectId } = task;
    w.createApproval({ id, projectId, turnId: null, taskId: task.id, title: `Merge "${task.title}"`, detail: { kind: 'merge', headSha, recommendation }, createdAt: at });
    const approval = need(w.approval(id), 'approval');
    w.emit({ type: 'approval.created', payload: { approval }, projectId, at });
    return approval;
  };

  // The approval itself only says that the last decision was a no. Without this, the Manager or the
  // merge policy could merge a commit right after the owner has declined it.
  const declinedKey = (taskId: Id, headSha: Sha): string => `merge-declined:${taskId}:${headSha}`;
  const isDeclined = (w: Reader, taskId: Id, headSha: Sha): boolean => w.messageByKey(declinedKey(taskId, headSha)) !== null && !w.mergeApproval(taskId, headSha);

  /** In review, `lastError` is set for this alone. The pages tell from it that the Manager can't simply approve. */
  const showDeclined = (w: Writer, taskId: Id, at: Ms): void => {
    w.updateTask(taskId, { lastError: DECLINED }, at);
    emitTask(w, taskId, at);
  };

  /** The word of a fresh review on this commit in place of the owner, which the Manager can read as well. */
  const reviewedKey = (taskId: Id, headSha: Sha): string => `fresh-good:${taskId}:${headSha}`;
  const isGood = (read: Reader, taskId: Id, headSha: Sha): boolean => read.messageByKey(reviewedKey(taskId, headSha)) !== null;
  /** A fresh review has left this commit to the owner. Another one would only be asked until somebody says yes. */
  const leftKey = (taskId: Id, headSha: Sha): string => `fresh-owner:${taskId}:${headSha}`;
  /** Who has to agree to the commit of this task. A no of the owner to it comes before this. */
  const approverOf = (read: Reader, task: TaskRecord, gates: readonly unknown[]): ReturnType<typeof mergeApprover> => {
    const { mergePolicy: policy, freshReview } = needProject(read, task.projectId);
    const isReviewed = task.headSha !== null && isGood(read, task.id, task.headSha);
    const approver = mergeApprover({ policy, gates, flags: task.flags, makers: task.makers, isOwners: isReviewedByOwner(read, task), freshReview, isReviewed });
    return task.headSha !== null && approver === 'reviewer' && read.messageByKey(leftKey(task.id, task.headSha)) !== null ? 'owner' : approver;
  };
  /** The same when one that stood in for the Manager could not say. It is the key of what the Manager was asked then. */
  const handedKey = (taskId: Id, headSha: Sha): string => `${REVIEW_KEY}handed:${taskId}:${headSha}`;
  /** For whom a fresh review has to look at this commit now, or null when none does. */
  const waitsFor = (read: Reader, task: TaskRecord): For | null => {
    const { id, headSha, state } = task;
    if (state !== 'review' || headSha === null || isReviewedByOwner(read, task) || isDeclined(read, id, headSha)) return null;
    const approver = approverOf(read, task, needProject(read, task.projectId).config.gates);
    if (approver === 'reviewer') return 'owner';
    if (approver === 'nobody' || read.mergeApproval(id, headSha) || asksOwner(read, id)) return null;
    return read.messageByKey(leftKey(id, headSha)) === null && read.messageByKey(handedKey(id, headSha)) === null ? 'lead' : null;
  };
  const asksOwner = (read: Reader, taskId: Id): boolean => read.pendingApprovals({ taskId }).some(({ detail }) => detail.kind === 'merge');

  const withdrawLetters = (w: Writer, { id, projectId }: TaskRecord): void => {
    for (const letter of w.pendingMessages(projectId, REVIEWER)) if (letter.taskId === id) w.withdrawMessage(letter.idempotencyKey);
  };
  const askFresh = (w: Writer, task: TaskRecord, who: For, gates: string, at: Ms): void => {
    const { id, projectId, headSha } = task;
    // For its conversation. The accounts are those of the Manager, so it has none.
    if (!w.role(projectId, REVIEWER_ROLE)) w.saveRole(projectId, REVIEWER_ROLE, { title: 'Reviewer', access: 'read', instructions: '', reportsTo: 'owner', contacts: [], active: true, bindings: [] });
    // What it says about the checks may have changed, also for the same commit.
    withdrawLetters(w, task);
    post(w, newId, { key: `${FRESH_KEY}${id}:${headSha}:${who}:${newId()}`, projectId, taskId: id, sender: 'system', recipient: REVIEWER, body: freshMessage(task, gates, who), badge: 'needs_review', wakes: true }, at);
  };
  const giveUpFresh = (w: Writer, task: TaskRecord, who: For, why: string, at: Ms): void => {
    withdrawLetters(w, task);
    if (who === 'owner') requestFor(w, task, task.headSha as Sha, why, at);
    else askLead(w, task, why, at);
  };
  /** `why`: how it comes that a fresh review doesn't decide about it. */
  const askLead = (w: Writer, task: TaskRecord, why: string | null, at: Ms): void => {
    const { id, projectId } = task;
    const headSha = task.headSha as Sha;
    const { config } = needProject(w, projectId);
    const declined = isDeclined(w, id, headSha);
    const body = reviewMessage(task, { why, gates: gatesOn(w, task, headSha), hasGates: config.gates.length > 0, byOwner: approverOf(w, task, config.gates) === 'owner', declined });
    const first = handedKey(id, headSha);
    tellLead(w, newId, { key: why === null || w.messageByKey(first) ? `${REVIEW_KEY}${newId()}` : first, task, body, badge: 'needs_review', wakes: true }, at);
  };

  const discarding = new Set<Id>();
  /** What an earlier merge of this task has stored belongs to another commit. */
  const startMerge = (w: Writer, taskId: Id, by: MergeYes['by'], reason: string | null, at: Ms): void => {
    const { headSha } = needTask(w, taskId);
    const isOwners = headSha !== null && w.mergeApproval(taskId, headSha);
    if (discarding.has(taskId)) throw new OrcError('busy', 'The folder of this task is being given back. Try again in a moment');
    // Left by an earlier version, or an answer to an old question: what the owner writes otherwise takes the task out of review.
    if (hasUnread(w, needTask(w, taskId))) throw new OrcError('conflict', "The worker of this task hasn't read the owner's last message yet. Request changes, so that it does");
    step(w, taskId, { t: 'merge_approved' }, at, { patch: { mergeSha: null, mergeBaseSha: null, stackSha: null, stackBaseSha: null, stackTopSha: null, lastError: null, mergeYes: isOwners ? { by: 'owner', reason: null } : { by, reason: reason || null } } });
  };

  const allow = (w: Writer, task: TaskRecord, approval: ApprovalRecord, at: Ms, push?: PushChoice): void => {
    resolve(w, approval, 'allowed', at);
    if (push) w.setPushWish(approval.id, push);
    // One that already merges waited for exactly this answer.
    if (task.state === 'review') startMerge(w, task.id, 'owner', null, at);
    else w.updateTask(task.id, { mergeYes: { by: 'owner', reason: null } }, at);
  };

  const decline = (w: Writer, task: TaskRecord, approval: ApprovalRecord, headSha: Sha, at: Ms): void => {
    resolve(w, approval, 'denied', at);
    // Nothing leads back from merging to the review, so there it stops with the owner.
    if (task.state === 'merging') step(w, task.id, { t: 'checks_unavailable' }, at, { patch: { lastError: DECLINED } });
    else showDeclined(w, task.id, at);
    // The page asks the owner what should be different, so the Manager has nothing to do.
    const next = task.state === 'merging' ? 'It waits until the owner lets it go on or cancels it.' : 'It stays in review until the owner says what should be different or cancels it.';
    const body = `The owner declined the merge of task ${task.id}. ${titled(task)}\n${next}`;
    tellLead(w, newId, { key: declinedKey(task.id, headSha), task, body, badge: 'needs_review', wakes: false }, at);
  };

  const sendBack: Review['sendBack'] = (w, taskId, by, at) => {
    const task = needTask(w, taskId);
    const asked = pending(w, taskId);
    const goesBack = by === 'owner' || task.correctivePasses < MAX_CORRECTIVE_PASSES;
    if (by === 'owner' && task.state === 'merging' && asked.length > 0) {
      // It waits for the owner in the middle of a merge. From there, only this way leads to the worker.
      step(w, taskId, { t: 'checks_unavailable' }, at);
      step(w, taskId, { t: 'owner_answered' }, at, { patch: { lastError: null } });
    } else {
      const lastError = goesBack ? null : 'The Manager wants changes, but the task has used all its corrective passes';
      step(w, taskId, { t: 'changes_requested', by }, at, { patch: { lastError } });
    }
    for (const approval of asked) resolve(w, approval, by === 'owner' ? 'denied' : 'expired', at);
    return goesBack;
  };

  const openUnchanged: Review['openUnchanged'] = (w, taskId, at) => {
    const task = needTask(w, taskId);
    expire(w, taskId, at);
    if (isOutdated(w, task)) return void sendBack(w, taskId, 'owner', at);
    // The owner sees in the state of the task that it is theirs to close.
    if (isReviewedByOwner(w, task)) return;
    tellLead(w, newId, { key: `${REVIEW_KEY}${newId()}`, task, body: unchangedMessage(task, needProject(w, task.projectId).baseBranch), badge: 'needs_review', wakes: true }, at);
  };

  const openReport: Review['openReport'] = (w, taskId, at) => {
    const task = needTask(w, taskId);
    if (isReviewedByOwner(w, task)) return;
    tellLead(w, newId, { key: `${REVIEW_KEY}${newId()}`, task, body: reportMessage(task), badge: 'needs_review', wakes: true }, at);
  };

  const gatesOn = (w: Writer, { id, projectId }: TaskRecord, headSha: Sha): string => {
    const { config } = needProject(w, projectId);
    const runs = w.gateRuns({ taskId: id, sha: headSha });
    // By the settings it was checked with. The project may have got others since.
    return gateLine({ hash: runs.at(-1)?.configHash ?? '', gates: config.gates.map(name => ({ name })) }, headSha, runs);
  };

  const pass = (w: Writer, task: TaskRecord, at: Ms): void => {
    const { headSha } = task;
    withdrawReview(w, task, at);
    if (task.kind === 'report') return openReport(w, task.id, at);
    if (headSha === null) return openUnchanged(w, task.id, at);
    if (isReviewedByOwner(w, task)) {
      // After a no, the owner knows of it and has the next word anyway.
      if (!isDeclined(w, task.id, headSha)) requestFor(w, task, headSha, null, at);
      return;
    }
    expire(w, task.id, at);
    const who = waitsFor(w, task);
    if (who !== null) return askFresh(w, task, who, gatesOn(w, task, headSha), at);
    // After a no, the owner has the next word, and the Manager has heard of it.
    if (!isDeclined(w, task.id, headSha)) askLead(w, task, null, at);
  };

  const chosen: Review['chosen'] = (w, task, at) => {
    const { id, headSha, state } = task;
    if (state !== 'review' && state !== 'merging') return;
    const isOwners = isReviewedByOwner(w, task);
    if (state === 'review' && (headSha === null || isOwners)) return pass(w, task, at);
    const isNo = headSha !== null && isDeclined(w, id, headSha);
    const approver = isNo ? 'owner' : approverOf(w, task, needProject(w, task.projectId).config.gates);
    // A merge that is under way looks at this again before its last step. One that stopped there to ask goes on.
    if (state === 'merging') return void (approver !== 'owner' && approver !== 'reviewer' && expire(w, id, at));
    if (approver === 'nobody') {
      // One task that can't merge now must not undo the choice for all others. The owner keeps the request for it.
      if (discarding.has(id)) return;
      expire(w, id, at);
      if (hasUnread(w, task)) return void sendBack(w, id, 'owner', at);
      return startMerge(w, id, 'nobody', null, at);
    }
    // The owner has the next word on a commit that they declined before, and one that was recommended
    // to them would only be read twice.
    if (pending(w, id).some(({ detail }) => detail.kind === 'merge' && detail.headSha === headSha && (isNo || detail.recommendation !== null))) return;
    pass(w, task, at);
  };

  return {
    open: (w, taskId, config, at) => {
      const task = needTask(w, taskId);
      const headSha = task.headSha as Sha;
      expire(w, taskId, at);
      if (isOutdated(w, task)) return void sendBack(w, taskId, 'owner', at);
      if (isReviewedByOwner(w, task) && !w.mergeApproval(taskId, headSha)) {
        // Also after a no to this very commit: nobody else would tell the owner that it is back.
        requestFor(w, task, headSha, null, at);
        return;
      }
      const declined = isDeclined(w, taskId, headSha);
      const approver = declined ? 'owner' : approverOf(w, task, config.gates);
      if (approver === 'nobody' || w.mergeApproval(taskId, headSha)) return startMerge(w, taskId, 'nobody', null, at);
      if (declined) showDeclined(w, taskId, at);
      const who = waitsFor(w, task);
      if (who !== null) return askFresh(w, task, who, gateLine(config, headSha, w.gateRuns({ taskId, sha: headSha, configHash: config.hash })), at);
      askLead(w, task, null, at);
    },
    openUnchanged,
    openReport,
    recommend: (w, task, headSha, note, at) => {
      const { config } = needMainProject(w, task.projectId);
      requireReview(task, headSha);
      if (isDeclined(w, task.id, headSha)) throw new OrcError('rule_broken', 'The owner declined the merge of this commit. It waits until the owner says what should be different or cancels it');
      const approver = approverOf(w, task, config.gates);
      // Otherwise the Manager could do without it.
      if (approver === 'reviewer' && !w.mergeApproval(task.id, headSha)) {
        if (pending(w, task.id).length > 0) return 'owner';
        throw new OrcError('rule_broken', 'This task changes what the checks run with, so a separate reviewer looks at it. There is nothing for you to do');
      }
      if (approver === 'owner' && !w.mergeApproval(task.id, headSha)) {
        requestFor(w, task, headSha, note, at);
        // One that came during this very turn would wake the Manager for the same commit again.
        withdrawReview(w, task, at);
        return 'owner';
      }
      expire(w, task.id, at);
      startMerge(w, task.id, 'lead', note, at);
      return 'merging';
    },
    pass,
    chosen,
    around: (w, projectId, change, at) => {
      const waiting = w.tasks({ projectId, states: ['review'] }).filter(({ headSha }) => headSha !== null);
      const before = waiting.map(task => approverOf(w, task, needProject(w, projectId).config.gates));
      change();
      waiting.forEach((task, i) => {
        if (approverOf(w, task, needProject(w, projectId).config.gates) !== before[i]) chosen(w, task, at);
      });
    },
    approve: (w, taskId, headSha, at, push) => {
      const task = needTask(w, taskId);
      needMainProject(w, task.projectId);
      if (task.state === 'merging') {
        requireHead(task, headSha);
        const [asked] = pending(w, taskId);
        if (asked) return allow(w, task, asked, at, push);
        // Pressed twice, or on two devices.
        const given = w.mergeApproval(taskId, headSha);
        if (given && push) w.setPushWish(given.id, push);
        if (given) return;
      }
      requireReview(task, headSha);
      allow(w, task, requestFor(w, task, headSha, null, at), at, push);
    },
    agree: (w, task, headSha, at) => resolve(w, requestFor(w, task, headSha, null, at), 'allowed', at),
    ask: (w, task, headSha, at) => void requestFor(w, task, headSha, null, at),
    sendBack,
    requestChanges: (w, taskId, by, text, at) => {
      const { projectId } = needTask(w, taskId);
      needMainProject(w, projectId);
      const goesBack = sendBack(w, taskId, by, at);
      // Also without a pass left: the worker needs it as soon as the owner lets the task go on.
      post(w, newId, { key: `changes:${newId()}`, projectId, taskId, ...(by === 'lead' && { sessionId: openSession(w, projectId, 'lead') }), sender: by, recipient: taskAddress(taskId), body: text, wakes: true }, at);
      return goesBack;
    },
    free: (w, taskId, text, at) => {
      const { projectId, headSha, lastError } = needTask(w, taskId);
      needMainProject(w, projectId);
      if (lastError === DECLINED || (headSha !== null && isDeclined(w, taskId, headSha))) throw new OrcError('rule_broken', 'The owner declined the merge of this task and decides what happens with it');
      if (wasStoppedForDanger(w, taskId)) throw new OrcError('rule_broken', 'Its worker was stopped because it tried dangerous commands. Only the owner can have it go on. You can still cancel it');
      const next = nextFree(w, taskId);
      if (next === null) throw new OrcError('rule_broken', `You have sent this task back ${MAX_LEAD_FREES} times after it had stopped. Now only the owner can. You can still cancel it`);
      step(w, taskId, { t: 'lead_freed' }, at, { patch: { lastError: null } });
      post(w, newId, { key: next.key, projectId, taskId, sessionId: openSession(w, projectId, 'lead'), sender: 'lead', recipient: taskAddress(taskId), body: text, wakes: true }, at);
      return next.left;
    },
    fresh: {
      isGood: (read, taskId, headSha) => isGood(read, taskId, headSha),
      isOpen: (read, letter) => {
        const task = letter.taskId === null ? null : read.task(letter.taskId);
        return task !== null && isLetterOf(letter, task, waitsFor(read, task)) && !asksOwner(read, task.id);
      },
      verdict: (w, turnId, verdict, reason, at) => {
        const letter = w.turnMessages(turnId).find(each => freshHead(each) !== undefined);
        const task = letter?.taskId == null ? null : w.task(letter.taskId);
        const who = task === null ? null : waitsFor(w, task);
        if (!letter || !task || who === null || !isLetterOf(letter, task, who)) throw new OrcError('expired', 'Nobody waits for this verdict any more. End your turn');
        needMainProject(w, task.projectId);
        const headSha = task.headSha as Sha;
        if (verdict === 'unsure' && who === 'lead') {
          giveUpFresh(w, task, who, `The reviewer leaves it to you:\n${quoted(reason)}`, at);
          return { result: 'The Manager decides. End your turn.' };
        }
        if (verdict === 'unsure') {
          requestFor(w, task, headSha, `The fresh review leaves this to you: ${reason}`, at);
          const body = `Task ${task.id} changed what the checks run with. A fresh review leaves it to the owner, who has been asked. ${titled(task)}\nIts reasons:\n${quoted(reason)}`;
          tellLead(w, newId, { key: leftKey(task.id, headSha), task, body, badge: 'update', wakes: false }, at);
          return { result: 'The owner decides. End your turn.' };
        }
        if (verdict === 'good' && who === 'lead') {
          const asks = approverOf(w, task, needProject(w, task.projectId).config.gates) === 'owner';
          const body = `A reviewer found task ${task.id} good, so ${asks ? 'the owner was asked to approve its merge' : 'it is merged now'}. ${titled(task)}\nWhat the reviewer says:\n${quoted(inShort(reason))}`;
          tellLead(w, newId, { key: `fresh-news:${newId()}`, task, body, badge: 'update', wakes: false }, at);
          if (asks) {
            requestFor(w, task, headSha, reason, at);
            return { result: 'The owner decides about the merge. End your turn.' };
          }
          startMerge(w, task.id, 'reviewer', reason, at);
          return { result: 'It is merged. End your turn.' };
        }
        if (verdict === 'good') {
          const body = `Task ${task.id} changed what the checks run with. A fresh review found it good, so it is merged now. ${titled(task)}\nIts reasons:\n${quoted(reason)}`;
          tellLead(w, newId, { key: reviewedKey(task.id, headSha), task, body, badge: 'update', wakes: false }, at);
          expire(w, task.id, at);
          startMerge(w, task.id, 'reviewer', reason, at);
          return { result: 'It is merged. End your turn.' };
        }
        const goesBack = sendBack(w, task.id, 'lead', at);
        post(w, newId, { key: `changes:${newId()}`, projectId: task.projectId, taskId: task.id, sender: REVIEWER, recipient: taskAddress(task.id), body: reason, wakes: true }, at);
        // The Manager didn't ask for these changes, so it has to hear that nobody works on them.
        if (goesBack && who === 'lead') tellLead(w, newId, { key: `fresh-news:${newId()}`, task, body: `A reviewer sent task ${task.id} back to its worker, who was told why. ${titled(task)}\nWhat is wrong:\n${quoted(inShort(reason))}`, badge: 'update', wakes: false }, at);
        if (!goesBack) tellStopped(w, newId, { key: `stuck:${newId()}`, task, reason: `A fresh review wants changes, and its worker has used all its corrective passes. ${reason}` }, at);
        return { result: goesBack ? 'Its worker gets your reason. End your turn.' : 'It has no corrective pass left, so the Manager or the owner decides. End your turn.' };
      },
      giveUp: (w, letter, why, at, stopped = false) => {
        const task = letter.taskId === null ? null : w.task(letter.taskId);
        const who = task === null ? null : waitsFor(w, task);
        if (task && who !== null && isLetterOf(letter, task, who) && pending(w, task.id).length === 0) giveUpFresh(w, task, stopped ? 'owner' : who, why, at);
      },
      readBefore: (read, turnId) => {
        const letter = read.turnMessages(turnId).find(each => freshHead(each) !== undefined);
        const task = letter?.taskId == null ? null : read.task(letter.taskId);
        // For the owner it reads everything: the Manager may have approved the earlier one, or nobody.
        return letter && freshFor(letter) === 'lead' && task?.conflict?.isReviewed ? task.conflict.headSha : null;
      },
    },
    watch: () => {
      const look = (): Ms => {
        const at = clock();
        let next = Infinity;
        for (const task of store.read.tasks({ states: ['review'] })) {
          if (needProject(store.read, task.projectId).mainState === 'elsewhere' || waitsFor(store.read, task) !== 'owner' || store.read.pendingApprovals({ taskId: task.id }).length > 0) continue;
          const left = task.stateSince + FRESH_REVIEW_MS - at;
          if (left > 0) next = Math.min(next, left);
          else store.tx(w => giveUpFresh(w, needTask(w, task.id), 'owner', `The fresh review has not come back for ${FRESH_REVIEW_MS / 60_000} minutes`, at));
        }
        return next;
      };
      return watchDue({ store, log }, { relevant: REVIEW_EVENTS, look, failure: 'Waiting reviews could not be looked through' });
    },
    expire,
    discarding,
    decide: turnApproval => (request, visitor) => {
      const { params, body } = request;
      const approval = need(store.read.approval(params.id), 'approval');
      const { detail, taskId } = approval;
      if (detail.kind !== 'merge' || taskId === null) {
        if (body.push) throw new OrcError('invalid', 'Only an approved merge can be pushed');
        if (!turnApproval) throw new OrcError('expired', NO_LONGER);
        return turnApproval(request, visitor);
      }
      if (body.remember) throw new OrcError('rule_broken', 'Only a command can be allowed for good, not a merge');
      needMainProject(store.read, approval.projectId);
      if (approval.status !== 'pending') throw new OrcError('expired', NO_LONGER);
      if (body.headSha !== detail.headSha) throw new OrcError('stale', 'This request is about another commit than the one you saw', { headSha: detail.headSha });
      store.tx(w => {
        const at = clock();
        const task = needTask(w, taskId);
        requireHead(task, detail.headSha);
        if (body.decision === 'allow') allow(w, task, approval, at, body.push);
        else decline(w, task, approval, detail.headSha, at);
      });
      return { ok: true };
    },
  };
};
