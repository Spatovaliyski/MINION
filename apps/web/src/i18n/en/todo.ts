/** What an agent has planned for its work. */
export default {
  title: 'Steps',
  show: 'Show all steps',
  line: '{{place}} of {{total}} · {{step}}',
  done: '{{done}} of {{total}} done',
  /** For screen readers, when the step changes. */
  now: 'Now: {{step}}',
  /** Said before each step to those who can't see its mark. */
  state: { done: 'Done:', doing: 'Going on:', open: 'To come:', stopped: 'Not finished:' },
  tokens: '{{number}} tokens',
  tool: 'Update the steps',
};
