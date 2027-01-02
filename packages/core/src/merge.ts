import { needsFreshReview, needsOwnerApproval, type Id, type GateDef, type GatePhase, type GateRunView, type MergePolicy, type ProjectConfig, type ReviewFlag, type Sha, type TaskState } from '@orc/contracts';

/**
 * The gates of one phase. The review may come before the slow ones, a merge never does. All of them run
 * then, also those that have passed on the same commit: a gate may need what an earlier one has made.
 */
export const gatesOf = <T extends Pick<GateDef, 'beforeReview'>>(phase: GatePhase, gates: readonly T[]): T[] =>
  gates.filter(({ beforeReview }) => phase === 'merge' || beforeReview);

export interface GateEvidence {
  /** True for a config without gates too: then there is nothing to prove, and the owner decides. */
  passed: boolean;
  /** Never ran for this commit and config, or only runs that were aborted. */
  missing: string[];
  running: string[];
  failed: string[];
}

/**
 * What the recorded runs prove about one exact commit. Runs for another commit or another gate
 * config prove nothing. The newest run of a gate decides, so a later failure outweighs a pass.
 * Verify and merge runs count alike, because the commit is the same. Give it all gates of the config
 * to know whether a commit may land: those of the review alone prove less.
 *
 * `from`: whether a commit may land is decided by runs on this computer alone (`here`). What another one says
 * about its runs is only its word. It is left out before the newest is picked, so it can't hide a failure here either.
 */
export const gateEvidence = (
  config: Pick<ProjectConfig, 'hash'> & { gates: readonly { name: string }[] },
  sha: Sha,
  runs: readonly GateRunView[],
  from: 'any' | 'here',
): GateEvidence => {
  const newest = new Map<string, GateRunView>();
  for (const run of runs) {
    if (run.sha !== sha || run.configHash !== config.hash || run.status === 'aborted') continue;
    if (from === 'here' && run.machineId !== undefined) continue;
    const other = newest.get(run.gate);
    if (!other || run.startedAt >= other.startedAt) newest.set(run.gate, run);
  }
  const evidence: GateEvidence = { passed: false, missing: [], running: [], failed: [] };
  for (const { name } of config.gates) {
    const run = newest.get(name);
    if (!run) evidence.missing.push(name);
    else if (run.status === 'running') evidence.running.push(name);
    else if (run.status !== 'passed' || run.exitCode !== 0) evidence.failed.push(name);
  }
  evidence.passed = evidence.missing.length + evidence.running.length + evidence.failed.length === 0;
  return evidence;
};

/**
 * Whose approval takes a task from review to merging. `lead`: a fresh review in place of the Manager, or the Manager when that one
 * can't say. It can always be replaced by the owner. `nobody`: passing gates are enough, but never for what another computer made. Its programs run here with
 * the last check, so somebody here has to agree first. `reviewer`: a fresh review, see REVIEWER_ROLE. With its yes the gates are enough,
 * whatever the policy, because it has read more closely than the Manager would.
 */
export const mergeApprover = (project: {
  policy: MergePolicy;
  gates: readonly unknown[];
  flags: readonly ReviewFlag[];
  /** The owner reviews it, because its role reports to them or because they chose to. */
  isOwners: boolean;
  /** Every other computer that made commits of it. Not `fromHelper`: that ends when the owner lets it go on here, and the commits stay. */
  makers: readonly Id[];
  /** As `ProjectRecord.freshReview`. */
  freshReview: boolean;
  /** A fresh review has said yes to this very commit. */
  isReviewed: boolean;
}): 'owner' | 'lead' | 'reviewer' | 'nobody' => {
  if (project.isOwners || project.policy === 'manual' || project.gates.length === 0 || needsOwnerApproval(project.flags, project.freshReview)) return 'owner';
  if (needsFreshReview(project.flags, project.freshReview)) return project.makers.length > 0 ? 'owner' : project.isReviewed ? 'nobody' : 'reviewer';
  if (project.policy === 'lead') return 'lead';
  return project.makers.length > 0 ? 'owner' : 'nobody';
};

export type MergeBlocker =
  | { code: 'not_merging' }
  /** The task stays in `merging`: ask the owner, and look again after the decision. */
  | { code: 'owner_approval' }
  | { code: 'gates'; evidence: GateEvidence };

/**
 * The last check before `merge_recorded` and the fast-forward. All of it is judged by what is
 * true now: the config from the current base, the current policy and the current flags.
 *
 * An approval counts for the head it was given for, gates count for the merge result. A lead's
 * approval isn't checked again, because it is what brought the task into `merging`.
 */
export const canMerge = (input: {
  state: TaskState;
  policy: MergePolicy;
  flags: readonly ReviewFlag[];
  isOwners: boolean;
  makers: readonly Id[];
  freshReview: boolean;
  isReviewed: boolean;
  config: Pick<ProjectConfig, 'hash'> & { gates: readonly { name: string }[] };
  headSha: Sha;
  /** What was checked, and what the base branch moves to. For a task in a stack, that is a merge of all of them. */
  mergeSha: Sha;
  /** The commit of an allowed merge approval by the owner, see `Reader.mergeApproval`. */
  ownerApprovedSha: Sha | null;
  runs: readonly GateRunView[];
}): { ok: true } | { ok: false; blockers: MergeBlocker[] } => {
  const blockers: MergeBlocker[] = [];
  if (input.state !== 'merging') blockers.push({ code: 'not_merging' });
  const approver = mergeApprover({ policy: input.policy, gates: input.config.gates, flags: input.flags, isOwners: input.isOwners, makers: input.makers, freshReview: input.freshReview, isReviewed: input.isReviewed });
  // Flags can be new since the review. There is no way back to it from here, so the owner looks at them.
  if ((approver === 'owner' || approver === 'reviewer') && input.ownerApprovedSha !== input.headSha) blockers.push({ code: 'owner_approval' });
  const evidence = gateEvidence(input.config, input.mergeSha, input.runs, 'here');
  if (!evidence.passed) blockers.push({ code: 'gates', evidence });
  return blockers.length === 0 ? { ok: true } : { ok: false, blockers };
};
