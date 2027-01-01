import { gateEvidence } from '@orc/core';
import type { GateRunView, Ms, ProjectConfig, Sha, TaskRecord } from '@orc/contracts';
import { needsOwnerApproval } from '@orc/contracts';
import { quoted } from '../tasks/text.ts';
import { SPARSE_FILE } from './flags.ts';

// What the app tells the Manager and the owner about checks and merges. Short, because the Manager pays
// for every word, and honest about what was not checked.

const MAX_NAMED = 10;
const MAX_FLAGS = 40;

export const named = (names: readonly string[]): string =>
  names.length <= MAX_NAMED ? names.join(', ') : `${names.slice(0, MAX_NAMED).join(', ')} and ${names.length - MAX_NAMED} more`;

export const titled = ({ title }: Pick<TaskRecord, 'title'>): string => `Its title:\n${quoted(title)}`;

/** About a task that went to the owner. The page shows it there, so a question of the Manager about it would be the second one. */
export const stoppedMessage = (task: Pick<TaskRecord, 'id' | 'title'>, reason: string, isForOwner: boolean): string =>
  `Task ${task.id} stopped. ${isForOwner ? 'It needs your decision.' : "The owner has been told and decides, so don't ask about it."} ${titled(task)}\nWhat happened:\n${quoted(reason)}`;

const took = (ms: Ms): string => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** What has passed on this commit, and by name what has not. */
export const gateLine = (config: Parameters<typeof gateEvidence>[0], sha: Sha, runs: readonly GateRunView[]): string => {
  if (config.gates.length === 0) return 'Nothing was checked automatically: this project has no gates.';
  const { missing, running, failed } = gateEvidence(config, sha, runs, 'any');
  const open = [...missing, ...running];
  const parts = config.gates.filter(({ name }) => !open.includes(name) && !failed.includes(name)).map(({ name }) => {
    const run = runs.findLast(other => other.gate === name && other.status === 'passed');
    const about = [...(run?.endedAt ? [took(run.endedAt - run.startedAt)] : []), ...(run?.machineId === undefined ? [] : ['on another computer'])];
    return about.length > 0 ? `${name} (${about.join(', ')})` : name;
  });
  return [
    parts.length > 0 ? `Gates passed on this commit: ${parts.join(', ')}.` : 'No gate has passed on this commit.',
    // The same commit again, after it has failed before its merge.
    ...(failed.length > 0 ? [`Failed on it earlier: ${failed.join(', ')}.`] : []),
    ...(open.length > 0 ? [`Not run on it yet: ${open.join(', ')}.`] : []),
    ...(failed.length + open.length > 0 ? ['All gates run before the merge, on its result.'] : []),
  ].join(' ');
};

/** Why only the owner can approve. */
const ownerReason = (config: ProjectConfig, { flags, makers }: Pick<TaskRecord, 'flags' | 'makers'>): string => {
  if (config.gates.length === 0) return 'the project has no gates';
  if (flags.some(({ path }) => path === SPARSE_FILE)) return 'this repository is a sparse checkout, so its gates may not have seen every file';
  if (needsOwnerApproval(flags)) return 'it changes protected files or what the gates run';
  if (makers.length > 0) return 'it was made on another computer';
  return 'the owner approves every merge in this project';
};

/** For a task without a commit. There is nothing that a gate or a merge could take, so it must not sound as if one had. */
export const unchangedMessage = (task: TaskRecord, baseBranch: string): string =>
  [
    `Task ${task.id} is finished and waits for your review. It changed nothing. ${titled(task)}`,
    `Its branch has no commit that ${baseBranch} lacks, so nothing was checked, and nothing can be merged.`,
    ...(task.submission ? [`Its worker says, and nobody has checked it:\n${quoted(task.submission.summary)}`] : []),
    'When no change was needed, call close_task. Otherwise call request_changes and say what is missing.',
    'Closing deletes its folder, also files that Git ignores, such as logs. If its result is only in one of those, have it put into the summary or a commit first.',
  ].join('\n');

/** What the Manager is told instead when a task ends in a report. */
export const reportMessage = (task: TaskRecord): string =>
  [
    `Task ${task.id} has handed in its report, which waits for your review. ${titled(task)}`,
    ...(task.submission ? [`Its result in short, and nobody has checked it:\n${quoted(task.submission.summary)}`] : []),
    'Read it with get_task. Then call accept_report with its id, or request_changes. Nothing is merged, so the owner need not agree.',
  ].join('\n');

/** `declined`: the owner has already said no to this very commit. */
export const reviewMessage = (task: TaskRecord, about: { config: ProjectConfig; runs: readonly GateRunView[]; byOwner: boolean; declined: boolean }): string => {
  const { config, runs, byOwner, declined } = about;
  const { id, headSha, flags, submission } = task;
  const marked = flags.slice(0, MAX_FLAGS).map(({ kind, path }) => `${kind}: ${path}`);
  if (flags.length > MAX_FLAGS) marked.push(`and ${flags.length - MAX_FLAGS} more`);
  return [
    `Task ${id} is finished and waits for your review. ${titled(task)}`,
    `Commit: ${headSha}`,
    gateLine(config, headSha as Sha, runs),
    ...(flags.length > 0 ? [`Look closely at:\n${quoted(marked.join('\n'))}`] : []),
    ...(submission ? [`Its worker says, and nobody has checked it:\n${quoted(submission.summary)}`] : []),
    ...(declined
      ? ["The owner has declined this very commit, so you can't approve it. Call request_changes if you know what should be different. Otherwise the owner decides, so don't ask about it."]
      : [
          'Read its changes with get_diff. Then call approve_task with this commit, or request_changes.',
          byOwner ? `Your approval is a recommendation, because ${ownerReason(config, task)}.` : 'Your approval starts the merge.',
        ]),
  ].join('\n');
};
