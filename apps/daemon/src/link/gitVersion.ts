import { MIN_LINK_GIT_VERSION, OrcError } from '@orc/contracts';
import type { Core } from '../core.ts';
import { findProgram, isOlder } from '../machine/setup.ts';

/** Refuses work with a linked computer while Git here is too old for it. One that is missing fails where it is used, as everywhere. */
export const needLinkGit = async (core: Core): Promise<void> => {
  const git = await findProgram(core, 'git');
  if (!git || !isOlder(git.version, MIN_LINK_GIT_VERSION)) return;
  // The other computer can read this too, where it follows "The other computer says".
  throw new OrcError('rule_broken', `Git ${git.version} on this computer is too old to share work with a linked computer. Update Git to ${MIN_LINK_GIT_VERSION} or newer`, { reason: 'git' });
};
