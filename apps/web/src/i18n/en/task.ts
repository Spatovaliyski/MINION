import type { ShownStatus } from 'utils/taskStatus';

export default {
  /** Shown only where a task ends in something else than changes. */
  report: 'Report',
  review: {
    manager: 'Reviewed before you',
    without: 'Merge without a review',
    /** From an estimate for a goal with three tasks. Nobody has measured it with real accounts yet. */
    cost: 'About 20 % more tokens',
    yours: 'You review it yourself',
    unreviewed: 'As soon as the checks pass',
    only_pc: 'Switch on at the computer',
  },
  status: {
    working: 'Working',
    waiting: 'Waiting',
    backlog: 'In the backlog',
    checking: 'Checking',
    review: 'Under review',
    merging: 'Merging',
    needs_you: 'Needs you',
    done: 'Done',
    closed: 'Closed',
    cancelled: 'Cancelled',
    failed: 'Failed',
  } satisfies Record<ShownStatus, string>,
  /** In place of "Working" for work that came back to its agent. */
  fixing: {
    conflict: 'Fixing a merge conflict',
    checks: 'Fixing failed checks',
    review: 'Making the requested changes',
  },
  checks: { passed: 'Checks passed', failed: 'Checks failed' },
  progress: '{{done}} of {{total}} done',
  /** After it, for what goes on or needs you. */
  progress_more: {
    working: '{{number}} in work',
    checking: '{{number}} in checks',
    review: '{{number}} in review',
    merging: '{{number}} merging',
    needs_you: '{{number}} for you',
    failed: '{{number}} stopped',
  },
  /** What the colours of the bar mean, on hover and for a screen reader. */
  progress_parts: {
    label: 'All tasks of the project. {{parts}}.',
    label_away: 'All tasks of the project, as last known. {{parts}}.',
    done: 'Green: {{number}} done',
    working: 'Violet: {{number}} with an agent at work',
    checking: 'Blue: {{number}} in checks',
    review: 'Blue: {{number}} in review',
    merging: 'Blue: {{number}} merging',
    needs_you: 'Orange: {{number}} waiting for you',
    failed: 'Red: {{number}} stopped',
    waiting: 'Grey: {{number}} waiting',
  },
};
