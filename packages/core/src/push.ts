import type { Id, Sha } from '@orc/contracts';

export interface GraphCommit {
  sha: Sha;
  parents: readonly Sha[];
}
/** The commits that `to` has and `from` lacks. All of `to` when `from` is null. */
export interface CommitRange {
  from: Sha | null;
  to: Sha;
}

/**
 * Which of these commits a range has. They must be everything between the remote and some commit of the base
 * branch, so what isn't among them is on the remote already, and so is all that came before it.
 */
export const createRanges = (commits: readonly GraphCommit[]): ((range: CommitRange) => ReadonlySet<Sha>) => {
  const parents = new Map(commits.map(commit => [commit.sha, commit.parents]));
  const upTo = (sha: Sha, stop: ReadonlySet<Sha>): Set<Sha> => {
    const found = new Set<Sha>();
    const open = [sha];
    for (let next = open.pop(); next !== undefined; next = open.pop()) {
      if (found.has(next) || stop.has(next) || !parents.has(next)) continue;
      found.add(next);
      open.push(...parents.get(next)!);
    }
    return found;
  };
  return ({ from, to }) => upTo(to, from === null ? new Set() : upTo(from, new Set()));
};

/** The task that each commit came with. What is missing was not made by MINION. */
export const tasksOfCommits = (commits: readonly GraphCommit[], merges: readonly { taskId: Id; mergeBaseSha: Sha; mergeSha: Sha }[]): ReadonlyMap<Sha, Id> => {
  const rangeOf = createRanges(commits);
  return new Map(merges.flatMap(({ taskId, mergeBaseSha, mergeSha }) => [...rangeOf({ from: mergeBaseSha, to: mergeSha })].map(sha => [sha, taskId] as const)));
};
