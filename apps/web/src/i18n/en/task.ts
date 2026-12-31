import type { ShownStatus } from 'utils/taskStatus';

export default {
  /** Shown only where a task ends in something else than changes. */
  report: 'Report',
  review: {
    manager: 'Manager reviews first',
    without: 'Merge without a review',
    /** From an estimate for a goal with three tasks. Nobody has measured it with real accounts yet. */
    cost: 'About 20 % more tokens',
    yours: 'You review it yourself',
    unreviewed: 'As soon as the checks pass',
    only_pc: 'Switch on at the PC',
  },
  status: {
    working: 'Working',
    waiting: 'Waiting',
    checking: 'Checking',
    review: 'In review',
    merging: 'Merging',
    needs_you: 'Needs you',
    done: 'Done',
    closed: 'Closed',
    cancelled: 'Cancelled',
    failed: 'Failed',
  } satisfies Record<ShownStatus, string>,
  progress: '{{done}} of {{total}} done',
};
