import { describe, expect, it } from 'vitest';
import { createRanges, tasksOfCommits } from '../push.ts';

const commit = (sha: string, ...parents: string[]) => ({ sha, parents });
/** The remote is at r. t1 was merged, then the owner committed o, then t2 was merged, which began before that. */
const commits = [commit('m2', 'o', 'b1'), commit('b1', 'm1'), commit('o', 'm1'), commit('m1', 'r', 'a2'), commit('a2', 'a1'), commit('a1', 'r')];

describe('the commits of a range', () => {
  it.each([
    [null, 'm2', ['m2', 'o', 'b1', 'm1', 'a2', 'a1']],
    ['m1', 'm2', ['m2', 'o', 'b1']],
    // Older than what waits.
    ['q', 'm1', ['m1', 'a2', 'a1']],
    ['r', 'gone', []],
  ])('from %s to %s', (from, to, expected) => {
    expect([...createRanges(commits)({ from, to })].sort()).toEqual(expected.sort());
  });
});

it('gives each commit to the task it came with, and leaves the owner theirs', () => {
  const tasks = tasksOfCommits(commits, [
    { taskId: 't1', mergeBaseSha: 'r', mergeSha: 'm1' },
    { taskId: 't2', mergeBaseSha: 'o', mergeSha: 'm2' },
    { taskId: 'long ago', mergeBaseSha: 'q', mergeSha: 'r' },
  ]);
  expect(Object.fromEntries(tasks)).toEqual({ m1: 't1', a2: 't1', a1: 't1', m2: 't2', b1: 't2' });
});
