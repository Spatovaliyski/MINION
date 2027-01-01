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
    detail: "Claude's or Codex's own safety check decides, which can use extra tokens. Risky actions are refused or come to you. With Codex, MINION does not see them first.",
  },
  full: {
    name: 'Full access',
    detail: 'Runs commands without asking, also outside the project. When MINION can not tell what one would do, the Manager decides. What looks destructive comes to you. After 5 minutes without your answer it is declined, and the agent goes on.',
  },
  note: "For the whole project, from each agent's next turn. Merges have their own setting.",
  only_pc: 'You can change this only on your PC.',
  confirm: {
    title: 'Turn on full access',
    warning:
      'Agents will run commands without asking you, with your user account. They can read and change files outside the project, use the network and whatever you are signed in to. A worktree does not stop them.',
    check: 'MINION still stops commands that look destructive, such as deleting a folder outside the project or a branch, and asks you. Only you can allow those. In a task, they are declined when you do not answer within 5 minutes, and the agent goes on without them. An agent without a team waits for you.',
    manager:
      'When MINION can not tell what a command would do, the Manager allows or declines it, or passes it on to you. You decide if it does not answer within 5 minutes, for an agent without a team and for roles that report to you. In a task, you have 5 minutes too, then it is declined. Nothing is allowed by waiting. The history of each task shows who decided.',
    limits:
      'It only reads the text of a command. It can not see what a script or a program does that the command starts, nor what an agent types into a program that already runs. Keep a backup of what you can not lose.',
    action: 'Turn on',
    cancel: 'Cancel',
  },
};
