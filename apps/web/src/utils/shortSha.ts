import type { Sha } from '@orc/contracts';

/** Enough of a commit's hash to recognise it. Only for reading: the daemon wants the whole one. */
export const shortSha = (sha: Sha): string => sha.slice(0, 7);
