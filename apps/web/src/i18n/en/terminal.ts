/** The owner's terminals in the side panel. */
export default {
  tabs: 'Terminals',
  // `number` only from the second one with the same name on.
  name: '{{shell}}',
  name_numbered: '{{shell}} {{number}}',
  new: 'New terminal',
  close: 'Close {{name}}',
  loading: 'Loading the terminals',
  failed: "The terminals couldn't be loaded. Check that MINION is running.",
  again: 'Try again',
  empty: {
    title: 'No terminal is open',
    of_project: "It opens in the project's folder and keeps running until you close it, also while you look at something else.",
    of_task: 'It opens in the folder of this task and keeps running until you close it, also while you look at something else.',
  },
  open: 'Open a terminal',
  in_project: "In the project's folder",
  in_task: 'In the folder of "{{title}}"',
  in_some_task: 'In the folder of a task',
  screen: 'Screen of {{name}}',
  // For screen readers, on the field that takes what you type.
  input: 'Type into {{name}}. {{keys}} leaves the terminal.',
  leave: '{{keys}} leaves the terminal',
  leave_keys: 'Ctrl+Shift+Enter',
  state: {
    connecting: 'Connecting…',
    lost: 'The connection is lost. What you type does not arrive. Connecting again…',
    refused: 'This browser no longer has access to MINION.',
    gone: 'This terminal is not there any more.',
  },
  ended: 'Ended with code {{code}}',
  another: 'Open a new one',
  too_many: 'MINION has as many terminals as it allows, in all projects together. Close one first.',
  no_folder: 'This folder is not there any more, so no terminal can open in it.',
  no_shell: "The terminal couldn't be started. The log has the details.",
};
