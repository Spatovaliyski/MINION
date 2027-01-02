import { gateEvidence } from '@orc/core';
import type { GateRunView, Ms, Sha, TaskRecord } from '@orc/contracts';
import { needsOwnerApproval } from '@orc/contracts';
import { quoted } from '../tasks/text.ts';
import { SPARSE_FILE } from './flags.ts';

// What the app tells the Manager and the owner about checks and merges. Short, because the Manager pays
// for every word, and honest about what was not checked.

const MAX_NAMED = 10;
const MAX_FLAGS = 40;
const MAX_REASON = 400;

export const named = (names: readonly string[]): string =>
  names.length <= MAX_NAMED ? names.join(', ') : `${names.slice(0, MAX_NAMED).join(', ')} and ${names.length - MAX_NAMED} more`;

/** The Manager reads it only to know, and it stays in its chat for good. */
export const inShort = (text: string): string => (text.length <= MAX_REASON ? text : `${text.slice(0, MAX_REASON).trimEnd()}…`);

export const titled = ({ title }: Pick<TaskRecord, 'title'>): string => `Its title:\n${quoted(title)}`;

/**
 * About a task that waits for the owner. The page shows it there, so a question of the Manager about it would be the second one.
 * `lead`: the Manager can have it go on, so that the work doesn't stand still while the owner is away.
 */
export const stoppedMessage = (task: Pick<TaskRecord, 'id' | 'title'>, reason: string, who: 'owner' | 'lead' | 'told'): string => {
  const next = {
    owner: 'It needs your decision.',
    told: "The owner has been told and decides, so don't ask about it.",
    lead: "You can have it go on: call request_changes and say what its worker should do differently, or cancel it (update_task) and plan the work another way. Leave it to the owner, who has been told, only when something is missing that no agent can give, such as a login.",
  }[who];
  return `Task ${task.id} stopped. ${next} ${titled(task)}\nWhat happened:\n${quoted(reason)}`;
};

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
const ownerReason = (hasGates: boolean, { flags, makers }: Pick<TaskRecord, 'flags' | 'makers'>): string => {
  if (!hasGates) return 'the project has no gates';
  if (flags.some(({ path }) => path === SPARSE_FILE)) return 'this repository is a sparse checkout, so its gates may not have seen every file';
  if (needsOwnerApproval(flags, false)) return 'it changes protected files or what the gates run';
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

/**
 * All that a fresh review is told. Without the worker's words, which only its change can prove. `gates`: see `gateLine`.
 * `who`: in whose place it decides.
 */
export const freshMessage = (task: TaskRecord, gates: string, who: 'owner' | 'lead'): string => {
  const { id, title, brief, acceptance, headSha, flags } = task;
  const settings = flags.filter(({ kind }) => kind === 'check_settings_changed').map(({ path }) => path);
  const others = flags.filter(({ kind }) => kind !== 'check_settings_changed').slice(0, MAX_FLAGS).map(({ kind, path }) => `${kind}: ${path}`);
  const before = who === 'lead' ? approvedBefore(task) : null;
  return [
    `Judge the change of task ${id}, commit ${headSha}. Its title:\n${quoted(title)}`,
    `What its worker was asked to do:\n${quoted(brief)}`,
    `Its acceptance criteria:\n${quoted(acceptance)}`,
    gates,
    ...(settings.length > 0 ? [`It changes what the checks run with, so that they passed proves less:\n${quoted([...settings.slice(0, MAX_FLAGS), ...(settings.length > MAX_FLAGS ? [`and ${settings.length - MAX_FLAGS} more`] : [])].join('\n'))}`] : []),
    ...(others.length > 0 ? [`Look closely at these:\n${quoted(others.join('\n'))}`] : []),
    before ?? `Read the change with get_diff (taskId "${id}").`,
    `Then call give_verdict. With "unsure" ${who === 'owner' ? 'the owner' : 'the Manager'} decides.`,
  ].join('\n');
};

/** Work that was approved and then conflicted has little that is new, and reading all of it again costs the most. */
const approvedBefore = ({ conflict }: TaskRecord): string | null =>
  conflict?.isReviewed
    ? `Commit ${conflict.headSha} of it was approved before. Then it conflicted with the base branch, and its worker resolved that. get_diff with "since" set to that commit shows only what was resolved or added.`
    : null;

/** `why`: how it comes that the Manager is asked, and no fresh review. `declined`: the owner has already said no to this very commit. */
export const reviewMessage = (task: TaskRecord, about: { why: string | null; gates: string; hasGates: boolean; byOwner: boolean; declined: boolean }): string => {
  const { why, gates, hasGates, byOwner, declined } = about;
  const { id, headSha, flags, submission } = task;
  const marked = flags.slice(0, MAX_FLAGS).map(({ kind, path }) => `${kind}: ${path}`);
  if (flags.length > MAX_FLAGS) marked.push(`and ${flags.length - MAX_FLAGS} more`);
  return [
    `Task ${id} is finished and waits for your review. ${titled(task)}`,
    ...(why === null ? [] : [why]),
    `Commit: ${headSha}`,
    gates,
    ...(flags.length > 0 ? [`Look closely at:\n${quoted(marked.join('\n'))}`] : []),
    ...(submission ? [`Its worker says, and nobody has checked it:\n${quoted(submission.summary)}`] : []),
    ...(declined
      ? ["The owner has declined this very commit, so you can't approve it. Call request_changes if you know what should be different. Otherwise the owner decides, so don't ask about it."]
      : [
          `${approvedBefore(task) ?? 'Read its changes with get_diff.'} Then call approve_task with this commit, or request_changes.`,
          byOwner ? `Your approval is a recommendation, because ${ownerReason(hasGates, task)}.` : 'Your approval starts the merge.',
        ]),
  ].join('\n');
};
