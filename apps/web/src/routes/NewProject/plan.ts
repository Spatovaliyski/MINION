import type { SetupView } from '@orc/contracts';

/** What to install, for a PC that lacks something agents need. Null when it has all of it. */
export const missingNeed = ({ ready, demo, programs }: SetupView): 'setup.need_git' | 'setup.need_agent' | null => {
  if (!ready) return 'setup.need_git';
  const agents = programs.filter(program => program.name !== 'git');
  // Simulated agents need no program.
  return demo || agents.length === 0 || agents.some(program => program.status === 'ok') ? null : 'setup.need_agent';
};
