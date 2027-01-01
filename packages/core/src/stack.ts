import type { Sha } from '@orc/contracts';

/** A task that was merged on top of others, see `TaskRecord.stackSha`. */
export interface Stacked {
  stackSha: Sha | null;
  stackBaseSha: Sha | null;
  stackTopSha: Sha | null;
}

/**
 * The stack that stands on this commit, from the bottom. Null when there is none, or when one of its
 * tasks is missing: whatever lies on top of that one contains its work.
 */
export const stackOn = <T extends Stacked>(tasks: readonly T[], base: Sha): T[] | null => {
  for (const [top, same] of Map.groupBy(tasks, task => task.stackTopSha)) {
    if (top === null) continue;
    const stack: T[] = [];
    let at = base;
    for (let left = same.length; left > 0 && at !== top; left--) {
      const next = same.find(task => task.stackBaseSha === at && task.stackSha !== null);
      if (!next) break;
      stack.push(next);
      at = next.stackSha as Sha;
    }
    if (stack.length > 0 && at === top) return stack;
  }
  return null;
};

/** The same for tasks that are all of one stack, when nobody knows any more what it stands on. */
export const wholeStack = <T extends Stacked>(tasks: readonly T[]): T[] | null => {
  const made = new Set(tasks.map(task => task.stackSha));
  const bottom = tasks.find(task => !made.has(task.stackBaseSha));
  return bottom?.stackBaseSha ? stackOn(tasks, bottom.stackBaseSha) : null;
};

/**
 * How many tasks of a stack to go on with, from the bottom. What has passed can land at once. What has
 * failed is halved until one task is left: that one stands on the base branch alone, so a failure is its own.
 * Each answer leads to a landing, a failure of one task, or a smaller number, so it comes to an end.
 */
export const stackPart = (stack: readonly Stacked[], resultOf: (sha: Sha) => 'passed' | 'failed' | null): number => {
  const results = stack.map(({ stackSha }) => (stackSha === null ? null : resultOf(stackSha)));
  const passed = results.lastIndexOf('passed') + 1;
  if (passed > 0) return passed;
  let count = stack.length;
  while (count > 1 && results[count - 1] === 'failed') count = Math.floor(count / 2);
  return count;
};
