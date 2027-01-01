/**
 * A gate proves something about one commit only if the files were that commit from start to end.
 * This package can't ask Git, so the daemon hands in what Git says.
 */
import { appendFileSync } from 'node:fs';
import { OrcError, type GateDef, type Sha } from '@orc/contracts';
import type { GateOptions, GateResult } from './run.ts';

/** `GitPort.head` and `GitPort.status` of the gate's worktree. */
export interface WorktreeSnapshot {
  head: Sha;
  dirty: string[];
}

const listed = (files: string[]) => `${files.slice(0, 20).join(', ')}${files.length > 20 ? ` and ${files.length - 20} more` : ''}`;

/** Turns a pass into a failure when the gate did not run on a clean, unmoved commit. */
export const judgeGate = (result: GateResult, before: WorktreeSnapshot, after: WorktreeSnapshot): GateResult => {
  if (result.status !== 'passed') return result;
  const reasons: string[] = [];
  if (before.dirty.length > 0) reasons.push(`the worktree already had uncommitted changes: ${listed(before.dirty)}`);
  else if (after.dirty.length > 0) reasons.push(`the gate changed the worktree: ${listed(after.dirty)}`);
  if (after.head !== before.head) reasons.push('HEAD moved while the gate ran');
  if (reasons.length === 0) return result;
  const note = `[The command succeeded, but it does not count as passed: ${reasons.join('; ')}. Files a gate writes on purpose belong in .gitignore.]`;
  return { status: 'failed', exitCode: result.exitCode, tail: `${result.tail}\n${note}` };
};

/**
 * Runs a gate between two snapshots. Rejects, so that nothing is ever recorded as passed, when the
 * worktree is dirty to begin with or a snapshot can't be taken.
 */
export const runGateChecked = async (
  gates: { run(gate: GateDef, options: GateOptions): Promise<GateResult> },
  gate: GateDef,
  options: GateOptions,
  snapshot: () => Promise<WorktreeSnapshot>,
): Promise<GateResult> => {
  const before = await snapshot();
  if (before.dirty.length > 0) {
    throw new OrcError('conflict', `The gate "${gate.name}" was not run, because the worktree has uncommitted changes: ${listed(before.dirty)}`);
  }
  const result = await gates.run(gate, options);
  const judged = judgeGate(result, before, await snapshot());
  if (judged !== result) appendFileSync(options.logPath, `\n${judged.tail.slice(judged.tail.lastIndexOf('\n') + 1)}\n`);
  return judged;
};
