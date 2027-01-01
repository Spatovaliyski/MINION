import type { Editor } from '@orc/contracts';

// Names of products. Typed by the contract, so a new editor without a name fails the typecheck.
const editor: Record<Editor, string> = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  zed: 'Zed',
};

export default {
  title: 'Open',
  task_title: 'Open folder',
  files: 'Files',
  terminal: 'Terminal',
  preview: 'App preview',
  preview_detail: 'Your running app, to mark a spot in it',
  page: '{{name}} in the browser',
  no_page: 'Page in the browser',
  problem: {
    no_folder: 'The folder is gone',
    no_remote: 'This project has no remote',
    no_address: 'Its remote has no web address',
    no_editor: 'None that MINION knows was found',
  },
  editor,
  no_editor: 'Editor',
  looking: 'Looking for more...',
  task_note: "An agent may be working in this folder. What you change there becomes part of its task.",
  failed: {
    gone: 'That is no longer there.',
    program: 'This program could not be started.',
  },
};
