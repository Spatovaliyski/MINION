export default {
  used: '{{pct}}% used',
  unknown: 'Usage unknown',
  resets: 'Resets {{time}}',
  time_left: '{{time}} (in {{left}})',
  left: {
    under_minute: 'less than 1min',
    minutes: '{{minutes}}min',
    hours: '{{hours}}h',
    hours_minutes: '{{hours}}h {{minutes}}min',
    days: '{{days}}d',
    days_hours: '{{days}}d {{hours}}h',
  },
  reset_passed: 'Reset since the last reading',
  stale: 'Stale, updated {{age}}',
  level: {
    warn: 'Getting close',
    windDown: 'Nearly used up. Work goes on until the limit',
    stop: 'No new turns until {{time}}',
    stop_no_reset: 'No new turns until the limit resets',
    with_reset: '{{level}}. {{resets}}',
  },
};
