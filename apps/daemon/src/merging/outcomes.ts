import { gatesFailedMessage } from '@orc/core';
import { MAX_CONFLICTS, MAX_CORRECTIVE_PASSES, taskAddress, type GatePhase, type Id, type Ms, type TaskPatch, type TaskRecord, type Writer } from '@orc/contracts';
import { need } from '../emit.ts';
import { redact } from '../redact.ts';
import { conflictReason, tellConflict, type FoundConflict } from '../tasks/conflicts.ts';
import { post } from '../tasks/post.ts';
import { step, wakesLead } from '../tasks/steps.ts';
import { tellStopped } from '../tasks/stuck.ts';
import { cut, cutStart } from '../tasks/text.ts';
import type { FailedGate } from './checkRun.ts';
import { named } from './texts.ts';

const MAX_ERROR = 5000;
/** For all failed gates together. Each can end with 200 lines of 2,000 characters, more than any model can read. */
const MAX_OUTPUT = 40_000;

/** What follows when a check or a merge didn't work out. All of it belongs into one transaction with the state. */
export interface Outcomes {
  gatesFailed(w: Writer, task: TaskRecord, result: { phase: GatePhase; baseBranch: string; failed: FailedGate[]; skipped: string[] }, at: Ms, patch?: TaskPatch): void;
  /** Its folder holds the open merge. `patch`: what the turn before has led to. */
  conflict(w: Writer, task: TaskRecord, baseBranch: string, found: FoundConflict, at: Ms, patch?: TaskPatch): void;
  /** The worker has to put something else right, which `reason` says. */
  sendBack(w: Writer, task: TaskRecord, reason: string, at: Ms, patch?: TaskPatch): void;
  /** It got as far as its merge without a commit that the base branch lacks. `patch` takes back what was stored for that merge. */
  nothingToMerge(w: Writer, task: TaskRecord, baseBranch: string, at: Ms, patch: TaskPatch): void;
  /** Nothing a worker could do about it. `key`: of the message to the Manager, for something that is asked only once. */
  unavailable(w: Writer, task: TaskRecord, reason: string, at: Ms, patch?: TaskPatch, key?: string): void;
}

export const createOutcomes = (newId: () => Id): Outcomes => {
  const tellStuck = (w: Writer, task: TaskRecord, reason: string, at: Ms, { key = `stuck:${newId()}`, isForWorker = true }: { key?: string | undefined; isForWorker?: boolean } = {}): void =>
    tellStopped(w, newId, { key, task, reason, isForWorker }, at);

  /** Back to the worker, or to the owner when it has no pass left. The worker then needs the message as soon as the owner lets the task go on. */
  const goBack = (w: Writer, task: TaskRecord, lastError: string, body: (passesLeft: number) => string, at: Ms, patch: TaskPatch = {}): void => {
    const effects = step(w, task.id, { t: 'gates_failed' }, at, { patch: { ...patch, lastError } });
    const { state, correctivePasses } = need(w.task(task.id), 'task');
    // The answer of the owner gives it all its passes back.
    const passesLeft = MAX_CORRECTIVE_PASSES - (state === 'ready' ? correctivePasses : 0);
    const address = taskAddress(task.id);
    post(w, newId, { key: `gates_failed:${newId()}`, projectId: task.projectId, taskId: task.id, sender: 'system', recipient: address, body: body(passesLeft), badge: 'failed', wakes: true }, at);
    if (wakesLead(effects)) tellStuck(w, task, `${lastError}. Its worker has used all its corrective passes`, at);
  };

  return {
    gatesFailed: (w, task, { phase, baseBranch, failed, skipped }, at, patch) => {
      const names = `The ${failed.length === 1 ? 'check' : 'checks'} ${named(failed.map(({ gate }) => `"${gate}"`))} failed`;
      // Nobody has heard of a late one before, so it must not sound as if the work had already landed.
      const where = failed.some(({ isLate }) => isLate) ? `in the last run before the merge, together with the latest ${baseBranch}. Nothing was merged` : `after the merge with the latest ${baseBranch}`;
      const lastError = phase === 'merge' ? `${names} ${where}` : names;
      const rest = skipped.length === 0 ? '' : `\n\nNot run after this failure: ${named(skipped)}.`;
      const shown = failed.map(gate => ({ ...gate, tail: cutStart(gate.tail, Math.floor(MAX_OUTPUT / failed.length)) }));
      goBack(w, task, lastError, passesLeft => `${gatesFailedMessage({ phase, failed: shown, passesLeft })}${rest}`, at, patch);
    },
    conflict: (w, task, baseBranch, found, at, patch = {}) => {
      const lastError = conflictReason(baseBranch, found.files);
      const effects = step(w, task.id, { t: 'merge_conflict' }, at, { patch: { ...patch, lastError, conflict: { ...found, at }, bringing: null } });
      tellConflict(w, newId, task, baseBranch, found, at);
      if (wakesLead(effects)) tellStuck(w, task, `${lastError}. It is the ${MAX_CONFLICTS + 1}th conflict of this task, so something keeps changing the same places`, at);
    },
    sendBack: (w, task, reason, at, patch) => {
      const text = cut(redact(reason), MAX_ERROR);
      goBack(w, task, text, () => `Your work could not be merged. ${text}. Put this right, then submit again.`, at, patch);
    },
    nothingToMerge: (w, task, baseBranch, at, patch) => {
      const why = `${baseBranch} already has every commit on the branch of this task`;
      const body = `${why}, so there was nothing to merge. If nothing more has to change, submit again and say why. Otherwise make the change first.`;
      goBack(w, task, `${why}, so there is nothing to merge`, () => body, at, patch);
    },
    unavailable: (w, task, reason, at, patch = {}, key) => {
      const lastError = cut(redact(reason), MAX_ERROR);
      step(w, task.id, { t: 'checks_unavailable' }, at, { patch: { ...patch, lastError } });
      tellStuck(w, task, lastError, at, { key, isForWorker: false });
    },
  };
};
