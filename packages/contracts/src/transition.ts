import type { ErrorKind, TaskState } from './common.ts';

/** The part of a task that decides what may happen next. */
export interface TaskCore {
  state: TaskState;
  /** Gate failures and lead change requests. Reset by an owner answer. */
  correctivePasses: number;
  /** Conflicts with the base branch that went back to its worker. Reset by an owner answer. */
  conflicts: number;
  /** Failed turns in a row. Reset by any turn that ends ok. */
  errorCount: number;
  /** Turns in a row that ended ok without a result or a question. */
  nudges: number;
  /** Interruptions in a row that nobody asked for. Reset by any turn that ends ok and by an owner answer. */
  interruptions: number;
  /**
   * A merge commit is recorded and the fast-forward may have begun: cancelling is no longer
   * possible. False again after `base_moved` and `base_blocked`, which changed nothing.
   */
  mergeRecorded: boolean;
}

export type TaskEvent =
  | { t: 'dispatched' }
  /** The turn ended ok, had a submission, and the daemon has committed the work. */
  | { t: 'submitted' }
  /** The same for a report. There is no commit, so it goes to the review at once. */
  | { t: 'reported' }
  /**
   * It handed something in, but the owner has written to it meanwhile. Back to `ready`, because its next
   * turn may change the result. It worked, so nothing counts against it.
   */
  | { t: 'submitted_unread' }
  /**
   * The turn ended ok and the worker called ask_lead in it, whether or not the answer is
   * already there. Wins over a submission: an agent with a question isn't done.
   */
  | { t: 'asked_lead' }
  | { t: 'turn_ended_without_result' }
  | { t: 'turn_limit' }
  /**
   * Back to `ready`; only a hold keeps it there. `asked`: by the owner, a message that interrupts,
   * or an orderly stop of the app. Without it, too many in a row go to `needs_owner`.
   */
  | { t: 'turn_interrupted'; asked: boolean }
  /** The worktree could not be prepared. To `needs_owner`: no worker can fix it, so it costs no corrective pass. */
  | { t: 'setup_failed' }
  /** `auth`, `overloaded` and `sandbox` aren't the task's fault and don't count. */
  | { t: 'turn_error'; kind: ErrorKind }
  | { t: 'gates_passed' }
  /** Submitted without a commit of its own: to `review` without any check, for somebody to read the result. */
  | { t: 'nothing_changed' }
  /** In `review`: the result of a task without a commit is accepted. It ends without a merge. */
  | { t: 'closed'; by: 'lead' | 'owner' }
  | { t: 'gates_failed' }
  /** Only the lead's requests use a corrective pass. */
  | { t: 'changes_requested'; by: 'lead' | 'owner' }
  | { t: 'merge_approved' }
  /** The end of a report. Never used for a task whose changes have to be merged. */
  | { t: 'report_accepted'; by: 'lead' | 'owner' }
  /** The merge commit is stored, the fast-forward comes next. */
  | { t: 'merge_recorded' }
  /** With the newest base branch, when the work was handed in or when it was to be merged. Its worker resolves it. */
  | { t: 'merge_conflict' }
  /** Someone else moved the base branch: merge and check again. */
  | { t: 'base_moved' }
  /** Uncommitted work in the owner's checkout is in the way. */
  | { t: 'base_blocked' }
  /**
   * While verifying or merging: the checks can't run for a reason no worker can fix, such as a
   * broken minion.json. To `needs_owner`, without using a corrective pass.
   */
  | { t: 'checks_unavailable' }
  | { t: 'merged' }
  | { t: 'owner_answered' }
  /** The Manager sends one that had stopped back to work. The caller checks that it may, see `MAX_LEAD_FREES`. */
  | { t: 'lead_freed' }
  /** The app itself made the commit of this task: it takes back the merge of another one. From `ready` straight to the checks. */
  | { t: 'taken_back' }
  | { t: 'cancelled' };
export type TaskEventType = TaskEvent['t'];

/**
 * What the caller must do in the same transaction (holds) or right after it (the rest).
 *
 * Question and pause holds are not effects. They are created at the moment of the ask_lead
 * call or the Stop, while the turn still runs. Created only when the turn ends, they would be
 * missing after a crash, and would come too late for an answer or message that was faster.
 */
export type Effect =
  | { e: 'hold'; kind: 'base_blocked' }
  | { e: 'release_holds' }
  | { e: 'wake'; who: 'lead' | 'task' }
  | { e: 'interrupt_turn' }
  | { e: 'abort_gates' }
  | { e: 'run_gates' }
  | { e: 'enqueue_merge' }
  | { e: 'remove_worktree' };

/** Pure, and the only way a task changes state. */
export type Transition = (
  task: TaskCore,
  event: TaskEvent,
) => { ok: true; next: TaskCore; effects: Effect[] } | { ok: false; code: 'illegal_transition' };
