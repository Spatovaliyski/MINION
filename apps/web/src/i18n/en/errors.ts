import type { ErrorCode } from '@orc/contracts';

// Typed by the contract's codes, so a new code without a message fails the typecheck.
const code: Record<ErrorCode | 'unknown', string> = {
  invalid: 'That request was not valid.',
  unauthorized: 'This device is not signed in.',
  forbidden: 'This is not allowed from here.',
  not_found: 'That no longer exists.',
  conflict: 'Something changed in the meantime. Check and try again.',
  stale: 'There is a newer version. Look at it before deciding.',
  expired: 'This can no longer be used.',
  busy: 'An agent is working on this. Try again when the turn has ended.',
  illegal_transition: 'That is not possible in the current state.',
  rule_broken: 'A rule does not allow this.',
  dependency_cycle: 'These tasks would wait for each other.',
  too_many_requests: 'Too many attempts. Wait a moment.',
  internal: 'Something went wrong in MINION.',
  unavailable: 'This is not available. A program may be missing.',
  offline: 'MINION cannot be reached.',
  unknown: 'Something went wrong.',
};

export default {
  code,
  old_git: 'Git on this computer is too old to share work with linked computers. Update Git to {{version}} or newer, then try again.',
  specific: {
    unauthorized: 'This device is not signed in. Pair it again on the computer.',
    forbidden: 'This is only possible on the computer that runs MINION.',
    conflict: 'Something changed in the meantime. Check and try again.',
    offline: 'MINION cannot be reached. Check that the computer is on and awake.',
  } satisfies Partial<Record<ErrorCode, string>>,
};
