/** Who decides what an agent may do, `components/ApprovalMenu`. */
export default {
  title: 'Approvals',
  current: 'Approvals: {{mode}}',
  ask: {
    name: 'Ask for approval',
    detail: 'Edits files in its folder. Asks you before anything else that needs it.',
  },
  auto: {
    name: 'Approve for me',
    detail: "Claude's or Codex's own safety check decides, which can use extra tokens. Risky actions are refused or come to you.",
  },
  full: {
    name: 'Full access',
    detail: 'Runs any command without asking, also outside the project.',
  },
  note: "For the whole project, from each agent's next turn. Merges have their own setting.",
  only_pc: 'You can change this only on your PC.',
  confirm: {
    title: 'Turn on full access',
    warning:
      'Agents will run any command without asking you, with your user account. They can read and change files outside the project, use the network and whatever you are signed in to. A worktree does not stop them.',
    action: 'Turn on',
    cancel: 'Cancel',
  },
};
