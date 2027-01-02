import type { InstallPhase, InstallProblem, ProgramInfo } from '@orc/contracts';

const source: Record<ProgramInfo['source'], string> = {
  own: 'Version {{version}}, installed by MINION.',
  system: 'Version {{version}}, found on this computer.',
  app: 'Version {{version}}, from the Claude app.',
  setting: 'Version {{version}}, at the place you chose.',
};

const phase: Record<InstallPhase, string> = {
  downloading: 'Downloading {{name}}.',
  unpacking: 'Unpacking {{name}}.',
  system: 'Answer the window of macOS that opened. It installs {{name}}, which can take some minutes.',
  testing: 'Trying out {{name}}. The first start can take a moment.',
};

const problem: Record<InstallProblem, string> = {
  unreachable: "{{name}} couldn't be downloaded. Check your connection and try again. If it keeps failing, follow the maker's instructions.",
  changed: 'What was downloaded is not the {{name}} that MINION knows, so it was deleted and never started. Try again.',
  disk: "There isn't enough room on the disk for {{name}}. Free up some space and try again.",
  broken: "{{name}} was downloaded but doesn't start on this computer. Nothing was left behind.",
  failed: "Installing {{name}} didn't work. Nothing was left behind.",
};

export default {
  title: 'Agents',
  intro: 'The programs your agents run in. MINION can install them for you.',
  source,
  phase,
  problem,
  program: 'Program',
  not_installed: 'Not installed. The download is {{size}}.',
  not_installed_no_offer: 'Not installed.',
  newer: 'Version {{version}} is ready to install ({{size}}).',
  install: 'Install',
  update: 'Update',
  instructions: "Maker's instructions",
  amount: '{{received}} of {{total}}',
  progress: 'Download of {{name}}',
  stop: 'Stop',
  remove: {
    action: 'Remove',
    title: 'Remove {{name}}?',
    deleted: 'This deletes the copy that MINION installed. Your accounts stay.',
    kept: 'If {{name}} is also installed on this computer in another way, MINION uses that one. Otherwise its agents stop working until you install it again.',
  },
  cancel: 'Cancel',
  accounts: 'Accounts',
  no_accounts: 'None yet.',
  open_accounts: 'Open Accounts',
  models: 'Models',
  local_only: 'Installing, updating and removing work only on your computer.',
};
