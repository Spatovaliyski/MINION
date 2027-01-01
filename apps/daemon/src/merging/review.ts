import { mergeApprover } from '@orc/core';
import { MAX_CORRECTIVE_PASSES, OrcError, REVIEW_KEY, taskAddress, type ApprovalRecord, type Id, type Ms, type ProjectConfig, type PushChoice, type Sha, type TaskRecord, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need, needMainProject, needProject } from '../emit.ts';
import type { Handler } from '../http/routes.ts';
import { post } from '../tasks/post.ts';
import { emitTask, hasUnread, isReviewedByOwner, needTask, step, tellLead, withdrawReview } from '../tasks/steps.ts';
import { gateLine, reportMessage, reviewMessage, titled, unchangedMessage } from './texts.ts';

export interface Review {
  /**
   * After the gates: asks the Manager for a review, or the owner for the merge when they review it themselves, or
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
  /** For commits that are no longer the result of the task. */
  expire(w: Writer, taskId: Id, at: Ms): void;
  /** Tasks whose folder is being given back. What is still in it may become a new commit, so no merge can start meanwhile. */
  readonly discarding: Set<Id>;
  /** Merge approvals belong to a task and not to a running turn, so they are decided here. */
  decide(turnApproval: Handler<'decideApproval'> | undefined): Handler<'decideApproval'>;
}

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

export const createReview = ({ store, clock, newId }: Core): Review => {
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
  const isDeclined = (w: Writer, taskId: Id, headSha: Sha): boolean => w.messageByKey(declinedKey(taskId, headSha)) !== null && !w.mergeApproval(taskId, headSha);

  /** In review, `lastError` is set for this alone. The pages tell from it that the Manager can't simply approve. */
  const showDeclined = (w: Writer, taskId: Id, at: Ms): void => {
    w.updateTask(taskId, { lastError: DECLINED }, at);
    emitTask(w, taskId, at);
  };

  const discarding = new Set<Id>();
  /** What an earlier merge of this task has stored belongs to another commit. */
  const startMerge = (w: Writer, taskId: Id, at: Ms): void => {
    if (discarding.has(taskId)) throw new OrcError('busy', 'The folder of this task is being given back. Try again in a moment');
    // Left by an earlier version, or an answer to an old question: what the owner writes otherwise takes the task out of review.
    if (hasUnread(w, needTask(w, taskId))) throw new OrcError('conflict', "The worker of this task hasn't read the owner's last message yet. Request changes, so that it does");
    step(w, taskId, { t: 'merge_approved' }, at, { patch: { mergeSha: null, mergeBaseSha: null, stackSha: null, stackBaseSha: null, stackTopSha: null, lastError: null } });
  };

  const allow = (w: Writer, task: TaskRecord, approval: ApprovalRecord, at: Ms, push?: PushChoice): void => {
    resolve(w, approval, 'allowed', at);
    if (push) w.setPushWish(approval.id, push);
    // One that already merges waited for exactly this answer.
    if (task.state === 'review') startMerge(w, task.id, at);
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
    if (hasUnread(w, task)) return void sendBack(w, taskId, 'owner', at);
    // The owner sees in the state of the task that it is theirs to close.
    if (isReviewedByOwner(w, task)) return;
    tellLead(w, newId, { key: `${REVIEW_KEY}${newId()}`, task, body: unchangedMessage(task, needProject(w, task.projectId).baseBranch), badge: 'needs_review', wakes: true }, at);
  };

  const openReport: Review['openReport'] = (w, taskId, at) => {
    const task = needTask(w, taskId);
    if (isReviewedByOwner(w, task)) return;
    tellLead(w, newId, { key: `${REVIEW_KEY}${newId()}`, task, body: reportMessage(task), badge: 'needs_review', wakes: true }, at);
  };

  /** `why`: for the Manager, how it comes that it is asked only now. */
  const pass = (w: Writer, task: TaskRecord, why: string, at: Ms): void => {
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
    const declined = isDeclined(w, task.id, headSha);
    const next = declined
      ? "The owner has declined this very commit, so you can't approve it. The owner decides what happens next."
      : 'get_task has what to look at closely, get_diff its changes. Then call approve_task with this commit, or request_changes.';
    const { config } = needProject(w, task.projectId);
    const runs = w.gateRuns({ taskId: task.id, sha: headSha });
    // By the settings it was checked with. The project may have got others since.
    const gates = gateLine({ hash: runs.at(-1)?.configHash ?? '', gates: config.gates.map(name => ({ name })) }, headSha, runs);
    const body = `Task ${task.id} waits for your review: ${why}. ${titled(task)}\nCommit: ${headSha}\n${gates}\n${next}`;
    tellLead(w, newId, { key: `${REVIEW_KEY}${newId()}`, task, body, badge: 'needs_review', wakes: !declined }, at);
  };

  const chosen: Review['chosen'] = (w, task, at) => {
    const { id, headSha, state } = task;
    if (state !== 'review' && state !== 'merging') return;
    const isOwners = isReviewedByOwner(w, task);
    const why = 'the owner wants you to review it now';
    if (state === 'review' && (headSha === null || isOwners)) return pass(w, task, why, at);
    const { mergePolicy: policy, config } = needProject(w, task.projectId);
    const isNo = headSha !== null && isDeclined(w, id, headSha);
    const approver = isNo ? 'owner' : mergeApprover({ policy, gates: config.gates, flags: task.flags, makers: task.makers, isOwners });
    // A merge that is under way looks at this again before its last step. One that stopped there to ask goes on.
    if (state === 'merging') return void (approver !== 'owner' && expire(w, id, at));
    if (approver === 'nobody') {
      // One task that can't merge now must not undo the choice for all others. The owner keeps the request for it.
      if (discarding.has(id)) return;
      expire(w, id, at);
      if (hasUnread(w, task)) return void sendBack(w, id, 'owner', at);
      return startMerge(w, id, at);
    }
    // The owner has the next word on a commit that they declined before, and the Manager would only
    // pay for reading one twice that it has recommended.
    if (pending(w, id).some(({ detail }) => detail.kind === 'merge' && detail.headSha === headSha && (isNo || detail.recommendation !== null))) return;
    pass(w, task, why, at);
  };

  return {
    open: (w, taskId, config, at) => {
      const task = needTask(w, taskId);
      const headSha = task.headSha as Sha;
      const { mergePolicy: policy } = needProject(w, task.projectId);
      expire(w, taskId, at);
      if (hasUnread(w, task)) return void sendBack(w, taskId, 'owner', at);
      if (isReviewedByOwner(w, task) && !w.mergeApproval(taskId, headSha)) {
        // Also after a no to this very commit: nobody else would tell the owner that it is back.
        requestFor(w, task, headSha, null, at);
        return;
      }
      const declined = isDeclined(w, taskId, headSha);
      const approver = declined ? 'owner' : mergeApprover({ policy, gates: config.gates, flags: task.flags, makers: task.makers, isOwners: false });
      if (approver === 'nobody' || w.mergeApproval(taskId, headSha)) return startMerge(w, taskId, at);
      if (declined) showDeclined(w, taskId, at);
      const runs = w.gateRuns({ taskId, sha: headSha, configHash: config.hash });
      const body = reviewMessage(task, { config, runs, byOwner: approver === 'owner', declined });
      tellLead(w, newId, { key: `${REVIEW_KEY}${newId()}`, task, body, badge: 'needs_review', wakes: true }, at);
    },
    openUnchanged,
    openReport,
    recommend: (w, task, headSha, note, at) => {
      const { mergePolicy: policy, config } = needMainProject(w, task.projectId);
      requireReview(task, headSha);
      if (isDeclined(w, task.id, headSha)) throw new OrcError('rule_broken', 'The owner declined the merge of this commit. It waits until the owner says what should be different or cancels it');
      if (mergeApprover({ policy, gates: config.gates, flags: task.flags, makers: task.makers, isOwners: isReviewedByOwner(w, task) }) === 'owner' && !w.mergeApproval(task.id, headSha)) {
        requestFor(w, task, headSha, note, at);
        // One that came during this very turn would wake the Manager for the same commit again.
        withdrawReview(w, task, at);
        return 'owner';
      }
      startMerge(w, task.id, at);
      return 'merging';
    },
    pass: (w, task, at) => pass(w, task, 'its role reports to you now, and no longer to the owner', at),
    chosen,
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
    ask: (w, task, headSha, at) => void requestFor(w, task, headSha, null, at),
    sendBack,
    requestChanges: (w, taskId, by, text, at) => {
      const { projectId } = needTask(w, taskId);
      needMainProject(w, projectId);
      const goesBack = sendBack(w, taskId, by, at);
      // Also without a pass left: the worker needs it as soon as the owner lets the task go on.
      post(w, newId, { key: `changes:${newId()}`, projectId, taskId, sender: by, recipient: taskAddress(taskId), body: text, wakes: true }, at);
      return goesBack;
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
