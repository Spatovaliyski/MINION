import {
  MAX_CONFLICTS,
  MAX_CORRECTIVE_PASSES,
  MAX_ERROR_RETRIES,
  MAX_NUDGES,
  MAX_UNASKED_INTERRUPTIONS,
  type Effect,
  type ErrorKind,
  type TaskCore,
  type TaskEvent,
  type TaskKind,
  type Transition,
  type TurnOutcome,
} from '@orc/contracts';

type Step = ReturnType<Transition>;

const WAKE_LEAD: Effect = { e: 'wake', who: 'lead' };
const WAKE_TASK: Effect = { e: 'wake', who: 'task' };
const ILLEGAL: Step = { ok: false, code: 'illegal_transition' };

/** The account or the machine has to be fixed, not the work. */
const NOT_THE_TASK: readonly ErrorKind[] = ['auth', 'overloaded', 'sandbox'];

/**
 * Back to the worker while it has passes left, otherwise to the owner. The lead only hears of the
 * second: until then it has nothing to do, and each message would cost one of its turns.
 */
const correct = (task: TaskCore, retry: Effect[], givenUp: Effect[]): Step =>
  task.correctivePasses < MAX_CORRECTIVE_PASSES
    ? { ok: true, next: { ...task, state: 'ready', correctivePasses: task.correctivePasses + 1 }, effects: retry }
    : { ok: true, next: { ...task, state: 'needs_owner' }, effects: givenUp };

/** As `correct`, with a limit of its own: a conflict says nothing against the work. */
const conflicted = (task: TaskCore): Step =>
  task.conflicts < MAX_CONFLICTS
    ? { ok: true, next: { ...task, state: 'ready', conflicts: task.conflicts + 1 }, effects: [WAKE_TASK] }
    : { ok: true, next: { ...task, state: 'needs_owner' }, effects: [WAKE_LEAD] };

const cancel = (task: TaskCore, ...stop: Effect[]): Step => ({
  ok: true,
  next: { ...task, state: 'cancelled' },
  effects: [...stop, { e: 'release_holds' }],
});

const fromRunning = (task: TaskCore, event: TaskEvent): Step => {
  switch (event.t) {
    case 'submitted':
      return { ok: true, next: { ...task, state: 'verifying', errorCount: 0, nudges: 0, interruptions: 0 }, effects: [{ e: 'run_gates' }] };
    case 'merge_conflict':
      // It handed its work in, and the newest base branch didn't fit.
      return conflicted({ ...task, errorCount: 0, nudges: 0, interruptions: 0 });
    case 'reported':
      return { ok: true, next: { ...task, state: 'review', errorCount: 0, nudges: 0, interruptions: 0 }, effects: [WAKE_LEAD] };
    case 'submitted_unread':
    case 'asked_lead':
      return { ok: true, next: { ...task, state: 'ready', errorCount: 0, nudges: 0, interruptions: 0 }, effects: [] };
    case 'turn_ended_without_result': {
      const next = { ...task, errorCount: 0, nudges: task.nudges + 1, interruptions: 0 };
      return next.nudges <= MAX_NUDGES
        ? { ok: true, next: { ...next, state: 'ready' }, effects: [WAKE_TASK] }
        : { ok: true, next: { ...next, state: 'needs_owner' }, effects: [WAKE_LEAD] };
    }
    case 'turn_limit':
      return { ok: true, next: { ...task, state: 'ready' }, effects: [] };
    case 'turn_interrupted': {
      if (event.asked) return { ok: true, next: { ...task, state: 'ready' }, effects: [] };
      const next = { ...task, interruptions: task.interruptions + 1 };
      return next.interruptions < MAX_UNASKED_INTERRUPTIONS
        ? { ok: true, next: { ...next, state: 'ready' }, effects: [] }
        : { ok: true, next: { ...next, state: 'needs_owner' }, effects: [WAKE_LEAD] };
    }
    case 'setup_failed':
      return { ok: true, next: { ...task, state: 'needs_owner' }, effects: [WAKE_LEAD] };
    case 'turn_error': {
      if (NOT_THE_TASK.includes(event.kind)) return { ok: true, next: { ...task, state: 'ready' }, effects: [] };
      // `nudges` stays: errors and empty turns taking turns would otherwise reset each other forever.
      const next = { ...task, errorCount: task.errorCount + 1 };
      return next.errorCount <= MAX_ERROR_RETRIES
        ? { ok: true, next: { ...next, state: 'ready' }, effects: [] }
        : { ok: true, next: { ...next, state: 'needs_owner' }, effects: [WAKE_LEAD] };
    }
    case 'cancelled':
      return cancel(task, { e: 'interrupt_turn' });
    default:
      return ILLEGAL;
  }
};

const fromVerifying = (task: TaskCore, event: TaskEvent): Step => {
  switch (event.t) {
    case 'gates_passed':
    case 'nothing_changed':
      return { ok: true, next: { ...task, state: 'review' }, effects: [WAKE_LEAD] };
    case 'gates_failed':
      return correct(task, [WAKE_TASK], [WAKE_LEAD]);
    case 'checks_unavailable':
      return { ok: true, next: { ...task, state: 'needs_owner' }, effects: [WAKE_LEAD] };
    case 'cancelled':
      return cancel(task, { e: 'abort_gates' });
    default:
      return ILLEGAL;
  }
};

const fromReview = (task: TaskCore, event: TaskEvent): Step => {
  switch (event.t) {
    case 'changes_requested':
      return event.by === 'owner'
        ? { ok: true, next: { ...task, state: 'ready' }, effects: [WAKE_TASK] }
        : // The lead learns from the answer to its own call that no passes are left.
          correct(task, [WAKE_TASK], []);
    case 'merge_approved':
      return { ok: true, next: { ...task, state: 'merging' }, effects: [{ e: 'enqueue_merge' }] };
    case 'closed':
      // The lead learns from the answer to its own call.
      return { ok: true, next: { ...task, state: 'closed' }, effects: [{ e: 'release_holds' }, { e: 'remove_worktree' }, ...(event.by === 'owner' ? [WAKE_LEAD] : [])] };
    case 'report_accepted':
      return { ok: true, next: { ...task, state: 'accepted' }, effects: [{ e: 'release_holds' }, ...(event.by === 'owner' ? [WAKE_LEAD] : [])] };
    case 'cancelled':
      return cancel(task);
    default:
      return ILLEGAL;
  }
};

const fromMerging = (task: TaskCore, event: TaskEvent): Step => {
  switch (event.t) {
    case 'base_moved':
      return { ok: true, next: { ...task, mergeRecorded: false }, effects: [{ e: 'enqueue_merge' }] };
    case 'base_blocked':
      return { ok: true, next: { ...task, mergeRecorded: false }, effects: [{ e: 'hold', kind: 'base_blocked' }] };
    case 'merged':
      return task.mergeRecorded
        ? { ok: true, next: { ...task, state: 'merged' }, effects: [{ e: 'release_holds' }, { e: 'remove_worktree' }, WAKE_LEAD] }
        : ILLEGAL;
  }
  // The base branch may already contain the work, so nothing may send it back or drop it now.
  if (task.mergeRecorded) return ILLEGAL;
  switch (event.t) {
    case 'merge_recorded':
      return { ok: true, next: { ...task, mergeRecorded: true }, effects: [] };
    case 'merge_conflict':
      return conflicted(task);
    case 'gates_failed':
      return correct(task, [WAKE_TASK], [WAKE_LEAD]);
    case 'checks_unavailable':
      return { ok: true, next: { ...task, state: 'needs_owner' }, effects: [WAKE_LEAD] };
    case 'cancelled':
      return cancel(task, { e: 'abort_gates' });
    default:
      return ILLEGAL;
  }
};

/**
 * Some things the caller has to know:
 * - `wake` means: make sure that agent has a message about this event. Some already exist, such
 *   as the feedback of a change request or the owner's answer.
 * - `asked_lead` wakes nobody, because the ask_lead call itself already told the lead.
 * - `cancelled` wakes nobody either. A lead that has tasks depending on this one must be told by
 *   the caller, unless the lead cancelled it itself.
 * - `nothing_changed` and `closed` are only for a change without a commit, `reported` and
 *   `report_accepted` only for a report. The caller has to check that, because a `TaskCore` doesn't
 *   say what the task is.
 * - After a restart in `merging` with a recorded merge, repeat only the fast-forward. Recording
 *   a second merge is refused until `base_moved` or `base_blocked` proves the first didn't land.
 */
export const transition: Transition = (task, event) => {
  switch (task.state) {
    case 'ready':
      if (event.t === 'dispatched') return { ok: true, next: { ...task, state: 'running' }, effects: [] };
      if (event.t === 'taken_back') return { ok: true, next: { ...task, state: 'verifying' }, effects: [{ e: 'run_gates' }] };
      return event.t === 'cancelled' ? cancel(task) : ILLEGAL;
    case 'running':
      return fromRunning(task, event);
    case 'verifying':
      return fromVerifying(task, event);
    case 'review':
      return fromReview(task, event);
    case 'merging':
      return fromMerging(task, event);
    case 'needs_owner':
      if (event.t === 'owner_answered' || event.t === 'lead_freed') {
        return { ok: true, next: { ...task, state: 'ready', correctivePasses: 0, conflicts: 0, errorCount: 0, nudges: 0, interruptions: 0 }, effects: [WAKE_TASK] };
      }
      return event.t === 'cancelled' ? cancel(task) : ILLEGAL;
    case 'merged':
    case 'closed':
    case 'accepted':
    case 'cancelled':
      return ILLEGAL;
  }
};

/** What the end of a worker's turn means for its task. All of it is about this turn only. */
export const turnEndEvent = (end: {
  outcome: TurnOutcome;
  errorKind: ErrorKind | null;
  /** It called ask_lead. */
  asked: boolean;
  submitted: boolean;
  /** Of its task. */
  kind: TaskKind;
  /**
   * Somebody wanted the interruption: the owner, a message that interrupts, or an orderly stop of
   * the app. Also true when stopping another turn ended the process that this one shared with it.
   */
  stopAsked: boolean;
}): TaskEvent => {
  switch (end.outcome) {
    case 'limit':
      return { t: 'turn_limit' };
    case 'interrupted':
      return { t: 'turn_interrupted', asked: end.stopAsked };
    case 'error':
      return { t: 'turn_error', kind: end.errorKind ?? 'other' };
    case 'ok':
      if (end.asked) return { t: 'asked_lead' };
      if (!end.submitted) return { t: 'turn_ended_without_result' };
      return end.kind === 'report' ? { t: 'reported' } : { t: 'submitted' };
  }
};
