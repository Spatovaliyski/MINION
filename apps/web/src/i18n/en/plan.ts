export default {
  label: 'What is being done',
  going: {
    agents_one: '1 agent works',
    agents_other: '{{count}} agents work',
    checks_one: '1 task is being checked',
    checks_other: '{{count}} tasks are being checked',
    merges_one: '1 task is being merged',
    merges_other: '{{count}} tasks are being merged',
  },
  since: 'For',
  waiting_one: 'Nothing is being done. 1 task waits',
  waiting_other: 'Nothing is being done. {{count}} tasks wait',
  /** While the Manager is at work, which the line below says. */
  next_one: '1 task comes next',
  next_other: '{{count}} tasks come next',
  finished_one: 'The task is done',
  finished_other: 'All {{count}} tasks are done',
  away: 'Not connected. This is how it was before.',
  done: '{{done}} of {{total}} done',
  /** For a narrow window. */
  done_short: '{{done}}/{{total}}',
  /** Where the project has more tasks than this goal. */
  done_goal: 'This goal: {{done}} of {{total}} done',
  show: 'Show who works on what',
  steps_of: 'Steps of {{name}}',
  empty: 'Nothing is being done. When agents work, you see here who works on what and how far each is.',
  /** What happens to a task now, after its title. */
  step: {
    working: 'Works',
    checking: 'Is being checked',
    checking_now: 'Is being checked: {{name}}',
    merging: 'Is being merged',
    merging_now: 'Is being merged, checks first: {{name}}',
  },
  more_one: '1 more on the board',
  more_other: '{{count}} more on the board',
};
