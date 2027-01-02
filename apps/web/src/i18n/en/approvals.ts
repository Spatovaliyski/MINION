/** Who decides what an agent may do, `components/ApprovalMenu`. */
export default {
  title: 'Approvals',
  current: 'Approvals: {{mode}}',
  ask: {
    name: 'Ask for approval',
    detail: 'Edits files in its folder. Asks you before anything else that needs it, but not for commands that only read. In a task, it goes on without that after 5 minutes.',
  },
  auto: {
    name: 'Approve for me',
    detail: "Claude's or Codex's own safety check decides, which can use extra tokens. What it leaves open in a task goes to the Manager, and what can not be undone to you, for 5 minutes. With Codex, MINION does not see the rest first.",
  },
  full: {
    name: 'Full access',
    detail: 'Runs commands without asking, also outside the project. When MINION can not tell what one would do, the Manager decides. What looks destructive comes to you. After 5 minutes without your answer it is declined, and the agent goes on.',
  },
  autonomy: {
    title: 'How much goes on without you',
    current: 'Without you: {{level}}',
    ask: { name: 'Ask me', detail: 'You decide about commands that need permission and about every merge. In a task, a command nobody answered is declined after 5 minutes.' },
    lead: {
      name: 'Manager decides',
      detail: 'The Manager answers workers about commands. A separate reviewer reads their work, and what it finds good is merged, also lockfiles, packages and test settings. The Manager decides when the reviewer is not sure.',
    },
    own: { name: 'On its own', detail: 'Agents run commands without asking, and work is merged when its checks pass. Lockfiles, packages and test settings still get a separate review.' },
    custom: { name: 'Your own mix', detail: 'You chose approvals and merging one by one in the project settings. One of the choices here replaces both.' },
    note: 'Always yours: protected files, what the checks start, force pushes, releases, and commands that could destroy something outside the project.',
    no_gates: 'This project has no checks, so you approve every merge, whatever you choose here.',
    only_pc: 'From this device you can only choose "Ask me".',
    confirm: {
      title: 'Let the team work on its own',
      merges: 'Finished work is merged without you once its checks pass. That starts now, also with work that already waits in review.',
    },
  },
  note: "For the whole project, from each agent's next turn. Merges have their own setting.",
  only_pc: 'You can change this only on your computer.',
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
