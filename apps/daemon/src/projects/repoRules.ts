import { MANUAL_FILES, type GitPort, type ProjectRecord } from '@orc/contracts';
import type { RepoRules } from '@orc/core';

const MAX_CHARS = 20_000;

/**
 * The repository's own guidance as committed on the base branch. Never from a worktree: there an
 * agent could change the rules it works by.
 */
export const readRepoRules = async (
  git: Pick<GitPort, 'head' | 'readFileAt'>,
  { rootPath, baseBranch }: Pick<ProjectRecord, 'rootPath' | 'baseBranch'>,
): Promise<RepoRules | null> => {
  const sha = await git.head(rootPath, baseBranch);
  for (const file of MANUAL_FILES) {
    const text = await git.readFileAt(rootPath, sha, file);
    if (text === null || text.trim() === '') continue;
    if (text.length <= MAX_CHARS) return { file, text };
    const kept = text.slice(0, MAX_CHARS).replace(/[\uD800-\uDBFF]$/, '');
    return { file, text: `${kept}\n[CUT HERE: ${kept.length} of ${text.length} characters shown. Read ${file} for the rest]` };
  }
  return null;
};
