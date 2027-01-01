import { gateEvidence, gatesOf } from '@orc/core';
import type { Id, Reader, Sha, TaskRecord, WaitReason } from '@orc/contracts';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import type { CheckCommit } from './checkRun.ts';

/** What a helper made is its own programs. They run here only when the owner has agreed to this commit, or to going on here with the task. */
const mayRunHere = (read: Reader, { id, fromHelper }: TaskRecord, sha: Sha): boolean => !fromHelper || read.mergeApproval(id, sha) !== null;

const noHelper = (read: Reader, { machineId, makers }: TaskRecord): WaitReason => {
  const madeOn = (id: Id): string => read.machine(id)?.name ?? 'another computer';
  if (machineId !== null) {
    const name = madeOn(machineId);
    return { code: 'machine_offline', text: `Made on ${name} and not approved yet, so its checks run there. They wait until it is connected`, until: null, machineId };
  }
  const [maker] = makers;
  const text = `Made on ${maker === undefined ? 'another computer' : madeOn(maker)} and not approved yet. Its checks wait for a computer that may run them`;
  return { code: 'machine_lost', text, until: null, ...(maker !== undefined && { machineId: maker }) };
};

/**
 * The one door to the checks of a commit. It knows which gates count in which phase, whether they have run already, and
 * which computer may run them. `here` is the only one so far.
 */
export const createChecks = ({ store: { read } }: Pick<Core, 'store'>, here: CheckCommit): CheckCommit => async (asked, signal) => {
  const { sha, taskId, phase } = asked;
  // From here on, only the gates of this phase exist. So a commit that has passed those of the review is not taken for a checked merge.
  const config = { ...asked.config, gates: gatesOf(phase, asked.config.gates) };
  // Checked before a crash or a pause, or in the other phase. Also without any gate in this phase, where there is nothing to run.
  if (gateEvidence(config, sha, read.gateRuns({ taskId, sha }), phase === 'merge' ? 'here' : 'any').passed) return { kind: 'passed' };
  // The last check is always this computer's own. Somebody has approved the work by then.
  const task = need(read.task(taskId), 'task');
  if (phase === 'verify' && !mayRunHere(read, task, sha)) return { kind: 'waiting', reason: noHelper(read, task) };
  return here({ ...asked, config }, signal);
};
