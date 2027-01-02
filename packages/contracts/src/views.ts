import { z } from 'zod';
import { turnActivitySchema } from './activity.ts';
import {
  accountStatusSchema,
  agentAddressSchema,
  approvalModeSchema,
  authKindSchema,
  errorKindSchema,
  gatePhaseSchema,
  gateStatusSchema,
  holdKindSchema,
  idSchema,
  mergePolicySchema,
  pushPolicySchema,
  messageBadgeSchema,
  msSchema,
  projectModeSchema,
  providerIdSchema,
  recipientSchema,
  roleNameSchema,
  sandboxStateSchema,
  senderSchema,
  shaSchema,
  taskKindSchema,
  taskStateSchema,
  tokenUseSchema,
  turnStateSchema,
  contextUseSchema,
  type Id,
} from './common.ts';
import { approvalViewSchema } from './approval.ts';
import { mergeYesSchema } from './away.ts';
import { branchFactsSchema, taskConflictSchema } from './branch.ts';
import { brainStatusSchema } from './brain.ts';
import { reviewFlagSchema } from './gates.ts';
import { machineSystemSchema, projectHelperSchema, projectMainSchema, projectPlaceSchema } from './link.ts';
import { installableSchema, packageSchema } from './installing.ts';
import { handoffSchema } from './handoff.ts';
import { modelInfoSchema, turnSetupSchema } from './models.ts';
import { pictureViewSchema } from './pictures.ts';
import { questionOptionSchema } from './question.ts';
import { quotaReadingSchema } from './quota.ts';
import { roleSchema } from './roles.ts';
import { waitReasonSchema } from './scheduler.ts';
import { todoListSchema } from './todo.ts';

// Every view can be built from the database alone, so events and snapshots never disagree.
// No view contains a folder of an account, a token, a token hash or a sign-in link.

/** The last known state of minion.json on the base branch. */
export const projectConfigSummarySchema = z.object({
  found: z.boolean(),
  gates: z.array(z.string()),
  hash: z.string().nullable(),
  error: z.string().nullable(),
});
export type ProjectConfigSummary = z.infer<typeof projectConfigSummarySchema>;

/** The conversation with a role other than the lead, beside its sessions. */
export const roleChatViewSchema = z.object({
  role: roleNameSchema,
  title: z.string(),
  pausedReason: z.string().nullable(),
  /** As `leadWait`. */
  wait: z.array(waitReasonSchema),
});
export type RoleChatView = z.infer<typeof roleChatViewSchema>;

export const projectViewSchema = z.object({
  id: idSchema,
  name: z.string(),
  rootPath: z.string(),
  baseBranch: z.string(),
  /** Who answers in its chat. What the other one has begun goes on. */
  mode: projectModeSchema,
  mergePolicy: mergePolicySchema,
  pushPolicy: pushPolicySchema,
  /** False: the owner reviews the results, whatever the policy says. A task can differ, see `TaskView.leadReviews`. */
  leadReviews: z.boolean(),
  /** See `ProjectRecord.freshReview`. */
  freshReview: z.boolean(),
  approvalMode: approvalModeSchema,
  /** Whether its agents get a tool for a to-do list and are asked to keep one. */
  agentTodos: z.boolean(),
  maxTurnsPerHour: z.number().int(),
  leadPausedReason: z.string().nullable(),
  /** Why the lead isn't running although it has something to read. Empty when it isn't waiting. */
  leadWait: z.array(waitReasonSchema),
  /** Only those that are paused or wait. */
  roleChats: z.array(roleChatViewSchema),
  config: projectConfigSummarySchema,
  /** Ignored files that every new worktree gets a copy of. Empty unless the owner chose some. */
  copyFiles: z.array(z.string()),
  /** Counted from tasks. `merged` has accepted reports too. `total` leaves out cancelled and closed ones, which never bring a result. */
  progress: z.object({ merged: z.number().int(), total: z.number().int() }),
  /** The goal that new work of the Manager is part of, by the id of its message. Null before the first one. See `Reader.projectUsage`. */
  goalId: idSchema.nullable(),
  /** The goal that came to its end last, by the id of its message. Null before the first one. See `Writer.finishGoals`. */
  doneGoalId: idSchema.nullable(),
  /** Which computer decides. Left out: this one, and it always did. */
  main: projectMainSchema.optional(),
  /** Those that may work for this project. Left out: none. */
  helpers: z.array(projectHelperSchema).optional(),
  /** The checks that helpers may run, by name. Left out: DEFAULT_HELPER_GATES, as far as the project has them. */
  helperGates: z.array(z.string()).optional(),
  /** Where its agents work on tasks. Left out: auto. */
  runsOn: projectPlaceSchema.optional(),
});
export type ProjectView = z.infer<typeof projectViewSchema>;

export const accountViewSchema = z.object({
  id: idSchema,
  alias: z.string(),
  provider: providerIdSchema,
  auth: authKindSchema,
  identity: z.string().nullable(),
  plan: z.string().nullable(),
  status: accountStatusSchema,
  sandbox: sandboxStateSchema,
  /** Why the sandbox isn't ready, as `SandboxCheck.note`. */
  sandboxNote: z.string().nullable(),
  checkedAt: msSchema.nullable(),
  maxParallel: z.number().int(),
  /** API-key accounts only. */
  monthlyBudgetUsd: z.number().nullable(),
  enabled: z.boolean(),
  limitedUntil: msSchema.nullable(),
  /** Every running turn, lead turns included. */
  running: z.number().int(),
  /** Nothing starts with these models until the owner checks the account again. Null: the provider's own choice. */
  blocked: z.array(z.object({ model: z.string().nullable(), reason: z.string() })),
  readings: z.array(quotaReadingSchema),
  /** Those it can choose, as last asked. Empty until the first sign-in was checked. */
  models: z.array(modelInfoSchema),
});
export type AccountView = z.infer<typeof accountViewSchema>;

export const taskViewSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  role: z.string(),
  kind: taskKindSchema,
  title: z.string(),
  /** As `ProjectView.goalId`. Null for one that the Manager didn't create for a goal. */
  goalId: idSchema.nullable(),
  state: taskStateSchema,
  /** Since when it has been in this state. */
  stateSince: msSchema,
  priority: z.number().int(),
  /** Parked: nothing starts it until it is taken out. Left out: it isn't. */
  backlog: z.literal(true).optional(),
  /** The owner has taken it off the board, which only ended tasks are. */
  clearedAt: msSchema.optional(),
  /** From its role: the owner reviews it and answers it, not the Manager. */
  reportsToOwner: z.boolean(),
  /** False: the owner has chosen to review it, for this task or for the whole project. Says nothing about a role that reports to the owner. */
  leadReviews: z.boolean(),
  /** The owner lets the Manager push its work once after the merge, without asking. */
  mayPush: z.boolean(),
  /** Chosen for this task by the Manager or the owner. Counts only where the role says AUTO_MODEL, see `modelFor`. */
  model: z.string().nullable(),
  /** As `model`, for roles with AUTO_EFFORT, see `effortFor`. */
  effort: z.string().nullable(),
  dependsOn: z.array(idSchema),
  correctivePasses: z.number().int(),
  branch: z.string().nullable(),
  /** The folder its agent works in. Null before it has one, after it was removed, and for a task that ends in a report. */
  worktree: z.string().nullable(),
  /** Null while the task has no commit of its own. In `review` that means: there is nothing to check or merge, only to close. */
  headSha: shaSchema.nullable(),
  mergeSha: shaSchema.nullable(),
  /** In `merging`, together with others: its own merge, the commit below it, and the last merge of the stack, which all its tasks share. */
  stackSha: shaSchema.nullable(),
  stackBaseSha: shaSchema.nullable(),
  stackTopSha: shaSchema.nullable(),
  flags: z.array(reviewFlagSchema),
  /** Why it isn't running. Empty unless the state is `ready`, or `verifying` while its checks have to wait for a helper. */
  wait: z.array(waitReasonSchema),
  waitUntil: msSchema.nullable(),
  /** The open session and its account. Null before the first turn and after the last. */
  sessionId: idSchema.nullable(),
  accountId: idSchema.nullable(),
  /** The agent's own words from report_progress. */
  progressNote: z.string().nullable(),
  /** Why it stopped or went back. In `review`: the owner declined this commit. */
  lastError: z.string().nullable(),
  /** All turns of its workers together, without those that reported nothing. Null while none has. */
  usage: tokenUseSchema.nullable(),
  /** The helper that has its folder and conversation. Left out: this computer, or nobody yet. */
  machineId: idSchema.optional(),
  /** Where it was chosen to run: THIS_COMPUTER or a helper. Left out: as the project. */
  runsOn: idSchema.optional(),
  /** The helpers that made commits of it. Left out: all of it was made here. Until it is approved, its code runs on none but them. */
  makers: z.array(idSchema).optional(),
  /** Who agreed to its merge. Left out: nobody yet, or it isn't known. */
  mergeYes: mergeYesSchema.optional(),
  /** The merged task that this one takes back. */
  takesBack: idSchema.optional(),
  /** Left out: no commit, or they aren't counted yet. */
  facts: branchFactsSchema.optional(),
  /** Its latest conflict with the base branch, resolved or not. */
  conflict: taskConflictSchema.optional(),
  createdAt: msSchema,
  updatedAt: msSchema,
});
export type TaskView = z.infer<typeof taskViewSchema>;

/** Whether it can still be chosen where the task runs: no computer has a conversation, a folder or commits of it yet. */
export const canChoosePlace = ({ state, machineId, makers = [], sessionId, worktree, headSha }: Pick<TaskView, 'state' | 'machineId' | 'makers' | 'sessionId' | 'worktree' | 'headSha'>): boolean =>
  state === 'ready' && machineId === undefined && makers.length === 0 && sessionId === null && worktree === null && headSha === null;

export const sessionViewSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  /** Null for the lead and for the conversation with another role, see `agentRoleOf`. */
  taskId: idSchema.nullable(),
  role: z.string(),
  accountId: idSchema,
  title: z.string(),
  runningTurn: z.object({ id: idSchema, startedAt: msSchema }).nullable(),
  /** What its running turn was started with, or else its last one. Null before the first. Left out when that turn is from before this was kept. */
  setup: turnSetupSchema.nullable().optional(),
  /** As of its last turn. Null while no turn could tell. `used` null: the provider does not report it. */
  context: contextUseSchema.nullable(),
  /** The names of the skills its agent has used, in the order of their first use, as far as the provider reports that. */
  skills: z.array(z.string()),
  /** Its agent's own plan, until the work is handed in or done. Left out: none. */
  todo: todoListSchema.optional(),
  createdAt: msSchema,
  endedAt: msSchema.nullable(),
  archivedAt: msSchema.nullable(),
});
export type SessionView = z.infer<typeof sessionViewSchema>;

/** It was given to a turn that was running already. `sent`: whether the agent has it is not confirmed, and it is never sent again by itself. */
export const messagePassedSchema = z.enum(['sent', 'read']);
export type MessagePassed = z.infer<typeof messagePassedSchema>;

export const messageViewSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  taskId: idSchema.nullable(),
  /** The sender's session for agents; for others the recipient's open session, if there was one. */
  sessionId: idSchema.nullable(),
  sender: senderSchema,
  recipient: recipientSchema,
  body: z.string(),
  badge: messageBadgeSchema,
  /**
   * Set when the message is the last text of a turn. The transcript then shows the message
   * in place of that block, so the answer isn't on screen twice.
   */
  source: z.object({ turnId: idSchema, block: z.string() }).nullable(),
  /**
   * The turn that read it. Null means queued, and goes back to null when that turn didn't end
   * ok. Always null for messages to the owner.
   */
  deliveredTurn: idSchema.nullable(),
  /** Null: it came with the start of a turn, or waits. */
  passed: messagePassedSchema.nullable(),
  createdAt: msSchema,
  /** Left out when there are none. */
  pictures: z.array(pictureViewSchema).optional(),
  /** The owner wrote it and no turn has had it yet, so `editMessage` can change it. `message.delivered` ends that for good. */
  isEditable: z.boolean().optional(),
});
export type MessageView = z.infer<typeof messageViewSchema>;

export const questionViewSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  /** `lead` also for a question to another role, see `askedRole`. */
  audience: z.enum(['owner', 'lead']),
  /** The role that was asked instead of the Manager. The owner can answer all the same. */
  askedRole: roleNameSchema.nullable(),
  askedBy: agentAddressSchema,
  /** What the owner should know before the question. Null also for one from before this was apart: its text has all. */
  context: z.string().nullable(),
  body: z.string(),
  /** Suggested answers. A free answer is always possible. */
  options: z.array(questionOptionSchema),
  /** More than one option may be chosen. */
  multiple: z.boolean(),
  /** The tasks that wait for the answer. */
  taskIds: z.array(idSchema),
  answer: z.string().nullable(),
  createdAt: msSchema,
  answeredAt: msSchema.nullable(),
});
export type QuestionView = z.infer<typeof questionViewSchema>;

/** Ends the letter that brings a worker's question to the Manager, which answers by this id. */
export const questionLine = (id: Id): string => `Question id: ${id}`;
/** The question that a letter to the Manager brings, if it does. */
export const questionIn = ({ recipient, sender, body }: Pick<MessageView, 'recipient' | 'sender' | 'body'>): Id | null =>
  recipient === 'lead' && sender !== 'owner' && sender !== 'system' ? (/\n\nQuestion id: ([\w-]+)$/.exec(body)?.[1] ?? null) : null;

export const holdViewSchema = z
  .object({
    id: idSchema,
    projectId: idSchema,
    /** Null covers every task in the project. The lead is never held. */
    taskId: idSchema.nullable(),
    questionId: idSchema.nullable(),
    kind: holdKindSchema,
    createdBy: senderSchema,
    reason: z.string(),
    expiresAt: msSchema.nullable(),
    createdAt: msSchema,
  })
  // An agent that wrongly concluded "the owner is testing" would freeze the whole project.
  .refine(h => h.kind !== 'owner_testing' || (h.createdBy === 'owner' && h.expiresAt !== null), {
    message: 'Only the owner can start testing, and it always expires',
  })
  .refine(h => (h.kind !== 'owner_question' && h.kind !== 'lead_question') || h.questionId !== null, {
    message: 'A question hold needs its question',
  });
export type HoldView = z.infer<typeof holdViewSchema>;

export const gateRunViewSchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    phase: gatePhaseSchema,
    gate: z.string(),
    sha: shaSchema,
    configHash: z.string(),
    status: gateStatusSchema,
    exitCode: z.number().int().nullable(),
    startedAt: msSchema,
    endedAt: msSchema.nullable(),
    /** The helper that says so. Proves nothing for a merge. Left out: it ran on this computer. */
    machineId: idSchema.optional(),
  })
  .refine(run => run.status !== 'passed' || run.exitCode === 0, { message: 'Only exit code 0 is a pass' });
export type GateRunView = z.infer<typeof gateRunViewSchema>;

/** `id`: each time a report is handed in, it is another one. */
export const taskReportSchema = z.object({ id: idSchema, text: z.string() });
export type TaskReport = z.infer<typeof taskReportSchema>;

export const taskDetailSchema = z.object({
  task: taskViewSchema,
  brief: z.string(),
  acceptance: z.string(),
  baseSha: shaSchema.nullable(),
  /** What the worker said when it submitted. A claim, not evidence. */
  submissionSummary: z.string().nullable(),
  /** The newest one of a report task, in Markdown. Whoever accepts it names its `id`. */
  report: taskReportSchema.nullable(),
  handoff: handoffSchema.nullable(),
  gateRuns: z.array(gateRunViewSchema),
  sessions: z.array(sessionViewSchema),
  questions: z.array(questionViewSchema),
  messages: z.array(messageViewSchema),
  /** The last requests of its agent in turns with full access, oldest first. Left out when there are none. */
  requests: z.array(approvalViewSchema).optional(),
  /** Those of the task itself. Left out when there are none. */
  pictures: z.array(pictureViewSchema).optional(),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

// Token use ---------------------------------------------------------------

/**
 * Who ran a turn. `lead`: the Manager. `review`: the Manager, woken for nothing but reviews, so a review it
 * did while it had something else to do counts as `lead`. `worker`: on a task. `adviser`: the conversation
 * with another role. `direct`: the agent that works without the team. In this order they are listed.
 */
export const tokenGroupSchema = z.enum(['lead', 'review', 'worker', 'adviser', 'direct']);
export type TokenGroup = z.infer<typeof tokenGroupSchema>;

export const groupUsageSchema = z.object({
  group: tokenGroupSchema,
  /** Turns that have ended. A running one is not counted yet. */
  turns: z.number().int().positive(),
  /** Those of them whose provider reported no tokens. `usage` is without them, so it is too low. */
  unreported: z.number().int().nonnegative(),
  usage: tokenUseSchema,
});
export type GroupUsage = z.infer<typeof groupUsageSchema>;

/**
 * A goal is named by a message the owner wrote to the Manager: the last one before the Manager planned the
 * first task, and until then the one that began it. `title`: the start of its text, empty for pictures alone.
 */
export const goalUsageSchema = z.object({ messageId: idSchema, title: z.string(), groups: z.array(groupUsageSchema) });
export type GoalUsage = z.infer<typeof goalUsageSchema>;

export const projectUsageSchema = z.object({
  /** All turns of the project, also those that are part of no goal. */
  groups: z.array(groupUsageSchema),
  /** Those of which a turn has ended, the newest first. */
  goals: z.array(goalUsageSchema),
});
export type ProjectUsage = z.infer<typeof projectUsageSchema>;

// Timeline ----------------------------------------------------------------

/**
 * One row of a transcript. `seq` is the event that first produced the row: it orders the
 * list, and it stays the same while the row's text or status is still changing.
 */
const row = { seq: z.number().int().positive(), at: msSchema };
export const timelineItemSchema = z.discriminatedUnion('kind', [
  /** `question`: what the message asks the Manager, as soon as it has an answer. */
  z.object({ ...row, kind: z.literal('message'), message: messageViewSchema, question: questionViewSchema.optional() }),
  z.object({ ...row, kind: z.literal('text'), turnId: idSchema, block: z.string(), text: z.string(), final: z.boolean() }),
  z.object({
    ...row,
    kind: z.literal('tool'),
    turnId: idSchema,
    callId: z.string(),
    name: z.string(),
    summary: z.string(),
    status: z.enum(['running', 'ok', 'failed', 'unknown']),
    /** As in `turn.tool`. */
    picture: pictureViewSchema.optional(),
    hasOutput: z.literal(true).optional(),
    endedAt: msSchema.optional(),
  }),
  z.object({
    ...row,
    kind: z.literal('turn'),
    turnId: idSchema,
    state: turnStateSchema,
    errorKind: errorKindSchema.nullable(),
    /** Why it didn't end ok. */
    reason: z.string().nullable(),
    endedAt: msSchema.nullable(),
    /** The last one of a running turn. What the turn has written or used since then counts for more. */
    activity: z.object({ at: msSchema, what: turnActivitySchema }).optional(),
  }),
  z.object({ ...row, kind: z.literal('approval'), approval: approvalViewSchema }),
  z.object({ ...row, kind: z.literal('question'), question: questionViewSchema }),
]);
export type TimelineItem = z.infer<typeof timelineItemSchema>;

export const timelinePageSchema = z.object({
  /** Oldest first within the page. */
  items: z.array(timelineItemSchema),
  /** Pass as `before` for the previous page. Null when this page reaches the start. */
  nextBefore: z.number().int().positive().nullable(),
  /** The page includes everything up to this event: apply only later ones to it. */
  seq: z.number().int().nonnegative(),
});
export type TimelinePage = z.infer<typeof timelinePageSchema>;

// Snapshots ---------------------------------------------------------------

/** Read in one transaction. `seq` is the last event it contains, `epoch` the database it came from. */
const position = { seq: z.number().int().nonnegative(), epoch: z.string() };

/** Everything the frame around a project needs, for all projects at once. */
export const overviewSchema = z.object({
  ...position,
  projects: z.array(projectViewSchema),
  accounts: z.array(accountViewSchema),
  /** Open sessions. */
  sessions: z.array(sessionViewSchema),
  /** Tasks that are not over: neither merged, closed nor cancelled. */
  tasks: z.array(taskViewSchema),
  /** Active. */
  holds: z.array(holdViewSchema),
  /** Pending. */
  approvals: z.array(approvalViewSchema),
  /** Unanswered and meant for the owner. */
  questions: z.array(questionViewSchema),
  /** Those that run now. */
  gateRuns: z.array(gateRunViewSchema),
});
export type Overview = z.infer<typeof overviewSchema>;

export const projectSnapshotSchema = z.object({
  ...position,
  project: projectViewSchema,
  /** The team. */
  roles: z.array(roleSchema),
  /** The agent of DIRECT_ROLE. Null until the owner first works without the team. */
  direct: roleSchema.nullable(),
  /** What the owner wants from every role in this project. */
  rules: z.string(),
  brain: brainStatusSchema,
  /** All of them, also merged, closed and cancelled. */
  tasks: z.array(taskViewSchema),
  /** Not archived. */
  sessions: z.array(sessionViewSchema),
  leadSessionId: idSchema.nullable(),
  holds: z.array(holdViewSchema),
  approvals: z.array(approvalViewSchema),
  /** Unanswered, for the owner or the lead. */
  questions: z.array(questionViewSchema),
  /** For each task the runs on its current head or merge commit. */
  gateRuns: z.array(gateRunViewSchema),
  /** Waiting to be read by an agent. Needed because a first message can exist before any session does. */
  queuedMessages: z.array(messageViewSchema),
});
export type ProjectSnapshot = z.infer<typeof projectSnapshotSchema>;

// Machine -----------------------------------------------------------------

const slotUse = z.object({ total: z.number().int(), inUse: z.number().int() });
export const systemViewSchema = z.object({
  computerName: z.string(),
  /** For texts that are only true on one of them. */
  system: machineSystemSchema,
  version: z.string(),
  cpuPct: z.number(),
  ramTotal: z.number(),
  ramFree: z.number(),
  ramOurs: z.number(),
  diskFree: z.number(),
  slots: z.object({ lead: slotUse, worker: slotUse }),
  /** Set while low disk or memory stops new turns. */
  resourceBlock: waitReasonSchema.nullable(),
});
export type SystemView = z.infer<typeof systemViewSchema>;

/**
 * worktrees: folders of tasks and checks. agent_temp: temporary files of agents. accounts: sign-ins
 * and chats of the agents. other: everything else in the data folder.
 */
export const storageKindSchema = z.enum(['worktrees', 'agent_temp', 'accounts', 'programs', 'logs', 'database', 'other']);
export type StorageKind = z.infer<typeof storageKindSchema>;
export const storageViewSchema = z.object({
  /** Null until the first measurement has ended. */
  measuredAt: msSchema.nullable(),
  /** Without `programs`, which no cleanup could give back. */
  totalBytes: z.number(),
  /** Null: no limit. */
  limitBytes: z.number().nullable(),
  /** One entry per kind, in the order of the enum. */
  parts: z.array(z.object({ kind: storageKindSchema, bytes: z.number() })),
  /** What the last cleanup gave back. Null before the first one since the start. */
  lastCleanup: z.object({ at: msSchema, freedBytes: z.number() }).nullable(),
  /** A measurement or cleanup is running. */
  busy: z.boolean(),
});
export type StorageView = z.infer<typeof storageViewSchema>;

export const setupViewSchema = z.object({
  programs: z.array(
    z.object({
      name: installableSchema,
      path: z.string().nullable(),
      version: z.string().nullable(),
      source: z.enum(['setting', 'own', 'system', 'app']).nullable(),
      minVersion: z.string().nullable(),
      status: z.enum(['ok', 'missing', 'too_old', 'broken']),
      /** The official installation page. */
      installUrl: z.url(),
      /** What this app can install: a program that is needed, or a newer version of its own copy. Null when there is nothing to do. */
      offer: packageSchema.nullable(),
    }),
  ),
  /** Git works. The programs of the agents come with their accounts. */
  ready: z.boolean(),
  hasAccount: z.boolean(),
  hasProject: z.boolean(),
  /** Of the computer that runs the daemon. The browser may be on another one. */
  system: machineSystemSchema,
  /** Simulated agents and sample data: the page says so on every screen. */
  demo: z.boolean(),
});
export type SetupView = z.infer<typeof setupViewSchema>;
