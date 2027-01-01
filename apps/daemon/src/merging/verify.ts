import { OrcError, type Id, type ReviewFlag, type Sha } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { isDecidedHere, need, needProject } from '../emit.ts';
import { describeError } from '../log.ts';
import { setWait, step } from '../tasks/steps.ts';
import type { ReadBase } from './baseConfig.ts';
import type { CheckCommit, Verdict } from './checkRun.ts';
import type { ReadFlags } from './flags.ts';
import type { Report } from './jobs.ts';
import type { Outcomes } from './outcomes.ts';
import type { Review } from './review.ts';
import { mayPass, type Setbacks } from './setbacks.ts';

export interface VerifyParts {
  core: Core;
  git: Git;
  readBase: ReadBase;
  readFlags: ReadFlags;
  check: CheckCommit;
  outcomes: Outcomes;
  review: Review;
  setbacks: Setbacks;
  report: Report;
}

export const BROKEN_CONFIG = "The checks can't run, because the project's configuration is broken";

/** For people. What nobody expected goes to the log instead. */
export const reasonOf = ({ log }: Core, error: unknown, taskId: Id): string => {
  if (error instanceof OrcError && error.code !== 'internal') return error.message;
  log('error', 'A task could not be checked or merged', { taskId, ...describeError(error) });
  return `${error instanceof OrcError ? error.message : 'Something unexpected happened'}. The log of the app has the details`;
};

/**
 * Checks the commit that a worker submitted. Can be repeated at any time: nothing counts before the last step.
 * Answers whether it has to wait for another computer, which is stored with the task then.
 */
export const createVerify = ({ core, git, readBase, readFlags, check, outcomes, review }: VerifyParts) =>
  async function verify(taskId: Id, signal: AbortSignal): Promise<boolean> {
    const { store, clock } = core;
    const task = need(store.read.task(taskId), 'task');
    const project = needProject(store.read, task.projectId);
    const { rootPath, baseBranch } = project;
    const { headSha } = task;

    if (headSha === null) {
      store.tx(w => {
        const now = need(w.task(taskId), 'task');
        if (now.state !== 'verifying' || now.headSha !== null || !isDecidedHere(w, now.projectId)) return;
        const at = clock();
        // What an earlier result has left, such as a merge whose gates failed, says nothing about this one.
        step(w, taskId, { t: 'nothing_changed' }, at, { patch: { flags: [], mergeSha: null, mergeBaseSha: null, lastError: null } });
        review.openUnchanged(w, taskId, at);
      });
      return false;
    }

    let verdict: Verdict;
    let found: Awaited<ReturnType<ReadBase>> | null = null;
    let flags: ReviewFlag[] | null = null;
    try {
      const base = await git.head(rootPath, baseBranch);
      found = await readBase(project.id, base);
      const { config, error } = found;
      if (config) {
        const from: Sha = (await git.mergeBase(rootPath, base, headSha)) ?? base;
        flags = await readFlags({ rootPath, from, to: headSha, base, config });
        verdict = await check({ project, taskId, priority: task.priority, phase: 'verify', sha: headSha, base, config }, signal);
      } else {
        verdict = { kind: 'unavailable', reason: `${BROKEN_CONFIG}. ${error}` };
      }
    } catch (error) {
      // It is tried again.
      if (!signal.aborted && mayPass(error)) throw error;
      verdict = signal.aborted ? { kind: 'aborted' } : { kind: 'unavailable', reason: `The checks can't run. ${reasonOf(core, error, taskId)}` };
    }
    if (verdict.kind === 'aborted') return false;

    return store.tx(w => {
      const now = need(w.task(taskId), 'task');
      // Cancelled in the meantime, or another computer decides about the project by now.
      if (now.state !== 'verifying' || now.headSha !== headSha || !isDecidedHere(w, now.projectId)) return false;
      const at = clock();
      const patch = flags ? { flags } : {};
      if (verdict.kind === 'passed' && found?.config) {
        step(w, taskId, { t: 'gates_passed' }, at, { patch: { ...patch, lastError: null } });
        review.open(w, taskId, found.config, at);
      } else if (verdict.kind === 'failed') {
        outcomes.gatesFailed(w, now, { phase: 'verify', baseBranch, ...verdict }, at, patch);
      } else if (verdict.kind === 'unavailable') {
        outcomes.unavailable(w, now, verdict.reason, at, patch);
      } else if (verdict.kind === 'waiting') {
        setWait(w, taskId, [verdict.reason], verdict.reason.until, at);
      }
      return verdict.kind === 'waiting';
    });
  };
