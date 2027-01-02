import { z } from 'zod';
import {
  approvalModeSchema,
  authKindSchema,
  contextUseSchema,
  errorKindSchema,
  gatePhaseSchema,
  gateStatusSchema,
  holdKindSchema,
  idSchema,
  LEAD_ROLE,
  mergePolicySchema,
  messageBadgeSchema,
  msSchema,
  projectModeSchema,
  providerIdSchema,
  pushPolicySchema,
  recipientSchema,
  roleNameSchema,
  senderSchema,
  shaSchema,
  taskKindSchema,
  taskStateSchema,
  tokenUseSchema,
  turnOutcomeSchema,
} from './common.ts';
import { storedEventSchema } from './events.ts';
import { projectConfigSchema, reviewFlagSchema } from './gates.ts';
import { handoffSchema } from './handoff.ts';
import { accountKeySchema, THIS_COMPUTER } from './link.ts';
import { NOTE_MAX_CHARS, noteTextSchema } from './memory.ts';
import { effortChoiceSchema, modelChoiceSchema, turnSetupSchema } from './models.ts';
import { pictureTypeSchema } from './pictures.ts';
import { questionOptionSchema } from './question.ts';
import { roleInputSchema } from './roles.ts';
import { MAX_TODO_STEP_CHARS, MAX_TODO_STEPS, todoStateSchema } from './todo.ts';

/**
 * What moves with a project to its new main. The old main may be in the wrong hands, so a row has no field for anything that
 * would be believed or run: no folder, log path, merge commit, permission to push, token, reference to a conversation of a
 * provider, or decided approval. The new main sets those itself. A field that isn't named here refuses the whole handover.
 *
 * The schema knows one row at a time. Whoever imports also refuses a row that names another project, or a task, session or turn that
 * didn't come along. It takes `branch` only as its own name for that task, and commits only when they arrived.
 */

const count = z.number().int().nonnegative();
const name = z.string().min(1).max(200);
const many = z.array(idSchema).max(1000);

/** An account by its key. The new main uses its own one with that key, and lists the others for the owner. */
const movedBindingSchema = z.strictObject({
  accountKey: accountKeySchema,
  provider: providerIdSchema,
  auth: authKindSchema,
  /** For the owner, when there is no such account. */
  alias: name,
  rank: z.number().int().min(0).max(20),
  model: modelChoiceSchema,
  effort: effortChoiceSchema.optional(),
});

/** What the owner sees and then sets here anew. It arrives with `ask`, `manual`, `ask`, no ignored files and on hold. */
const oldChoices = {
  mergePolicy: mergePolicySchema,
  pushPolicy: pushPolicySchema,
  approvalMode: approvalModeSchema,
  copyFiles: z.array(z.string().min(1).max(500)).max(50),
};

export const handoverRowSchema = z.discriminatedUnion('row', [
  z.strictObject({
    row: z.literal('project'),
    id: idSchema,
    name,
    baseBranch: name,
    mode: projectModeSchema,
    ...oldChoices,
    leadReviews: z.boolean(),
    agentTodos: z.boolean(),
    maxTurnsPerHour: z.number().int().min(1).max(1000),
    rules: z.string().max(20_000),
    helperGates: z.array(z.string().max(40)).max(20).nullable(),
    /** Linked computers stay behind, so "only on those" does too. */
    runsOn: z.literal(THIS_COMPUTER).optional(),
    doneGoalId: idSchema.nullable(),
    createdAt: msSchema,
  }),
  z
    .strictObject({
      row: z.literal('role'),
      name: roleNameSchema,
      ...roleInputSchema.required({ reportsTo: true, contacts: true, active: true }).shape,
      bindings: z.array(movedBindingSchema).max(10),
    })
    .refine(role => role.name !== LEAD_ROLE || role.access === 'read', 'The lead can only read and delegate'),
  z.strictObject({
    row: z.literal('task'),
    id: idSchema,
    role: roleNameSchema.refine(role => role !== LEAD_ROLE, 'The lead does not take tasks'),
    kind: taskKindSchema,
    title: z.string().max(200),
    brief: z.string().max(20_000),
    acceptance: z.string().max(20_000),
    /** What was being done, checked or merged begins again, so those states never cross. */
    state: taskStateSchema.exclude(['running', 'verifying', 'merging']),
    priority: z.number().int().min(-100).max(100),
    model: z.string().max(100).nullable(),
    effort: z.string().max(40).nullable(),
    dependsOn: many,
    planAfter: z.boolean(),
    leadReviews: z.boolean().nullable(),
    backlog: z.literal(true).optional(),
    clearedAt: msSchema.optional(),
    /** It was to run on the new main. Any other choice stays behind. */
    runsOn: z.literal(THIS_COMPUTER).optional(),
    correctivePasses: count,
    errorCount: count,
    nudges: count,
    interruptions: count,
    branch: name.nullable(),
    baseSha: shaSchema.nullable(),
    headSha: shaSchema.nullable(),
    flags: z.array(reviewFlagSchema).max(10_000),
    handoff: handoffSchema.nullable(),
    submission: z.strictObject({ turnId: idSchema, summary: z.string().max(4000), report: z.string().max(30_000).optional() }).nullable(),
    progressNote: z.string().max(300).nullable(),
    lastError: z.string().nullable(),
    goalId: idSchema.nullable(),
    createdAt: msSchema,
    updatedAt: msSchema,
  }),
  /** All of them are ended. The next turn starts from the handoff. */
  z.strictObject({
    row: z.literal('session'),
    id: idSchema,
    taskId: idSchema.nullable(),
    role: roleNameSchema,
    /** Null when the account had no identity. Without one of the same key here, the session shows none. */
    accountKey: accountKeySchema.nullable(),
    title: z.string().max(200),
    handoff: handoffSchema.nullable(),
    costTotalUsd: z.number().nonnegative(),
    context: contextUseSchema.nullable(),
    skills: z.array(z.string().max(200)).max(1000),
    todo: z
      .strictObject({
        turnId: idSchema,
        steps: z.array(z.strictObject({ text: z.string().min(1).max(MAX_TODO_STEP_CHARS), state: todoStateSchema })).min(1).max(MAX_TODO_STEPS),
        usage: tokenUseSchema.optional(),
      })
      .nullable(),
    createdAt: msSchema,
    endedAt: msSchema,
    archivedAt: msSchema.nullable(),
  }),
  z.strictObject({
    row: z.literal('turn'),
    id: idSchema,
    sessionId: idSchema,
    prompt: z.string(),
    setup: turnSetupSchema.nullable(),
    state: turnOutcomeSchema,
    errorKind: errorKindSchema.nullable(),
    reason: z.string().nullable(),
    costUsd: z.number().nonnegative().nullable(),
    usage: tokenUseSchema.nullable(),
    goalId: idSchema.nullable(),
    isReview: z.boolean(),
    startedAt: msSchema,
    endedAt: msSchema,
  }),
  z.strictObject({
    row: z.literal('message'),
    id: idSchema,
    idempotencyKey: z.string().min(1).max(300),
    taskId: idSchema.nullable(),
    sessionId: idSchema.nullable(),
    sender: senderSchema,
    recipient: recipientSchema,
    body: z.string(),
    badge: messageBadgeSchema,
    source: z.strictObject({ turnId: idSchema, block: z.string() }).nullable(),
    wakes: z.boolean(),
    attempts: count,
    deliveredTurn: idSchema.nullable(),
    createdAt: msSchema,
  }),
  z
    .strictObject({
      row: z.literal('question'),
      id: idSchema,
      sessionId: idSchema,
      turnId: idSchema,
      audience: z.enum(['owner', 'lead']),
      askedRole: roleNameSchema.nullable(),
      askedBy: senderSchema,
      context: z.string().nullable(),
      body: z.string(),
      options: z.array(questionOptionSchema).max(20),
      multiple: z.boolean(),
      answer: z.string().nullable(),
      createdAt: msSchema,
      answeredAt: msSchema.nullable(),
    })
    .refine(({ answer, answeredAt }) => (answer === null) === (answeredAt === null), 'An answer has its time'),
  z
    .strictObject({
      row: z.literal('hold'),
      id: idSchema,
      taskId: idSchema.nullable(),
      questionId: idSchema.nullable(),
      kind: holdKindSchema,
      createdBy: senderSchema,
      reason: z.string(),
      expiresAt: msSchema.nullable(),
      releasedAt: msSchema.nullable(),
      createdAt: msSchema,
    })
    .refine(h => h.kind !== 'owner_testing' || (h.createdBy === 'owner' && h.expiresAt !== null), 'Only the owner can start testing, and it always expires')
    .refine(h => (h.kind !== 'owner_question' && h.kind !== 'lead_question') || h.questionId !== null, 'A question hold needs its question'),
  /** On the new main it counts as a run of the old one, so never for a merge. */
  z
    .strictObject({
      row: z.literal('gate_run'),
      id: idSchema,
      taskId: idSchema,
      phase: gatePhaseSchema,
      gate: z.string().max(40),
      sha: shaSchema,
      configHash: z.string().max(200),
      status: gateStatusSchema.exclude(['running']),
      exitCode: z.number().int().nullable(),
      startedAt: msSchema,
      endedAt: msSchema,
      /** Its log comes as a part of its own. */
      hasLog: z.boolean(),
    })
    .refine(run => run.status !== 'passed' || run.exitCode === 0, 'Only exit code 0 is a pass'),
  z.strictObject({ row: z.literal('role_chat'), role: roleNameSchema, pausedReason: z.string().nullable() }),
  z.strictObject({
    row: z.literal('note'),
    id: idSchema,
    text: noteTextSchema,
    /** Null: the owner. */
    author: z.strictObject({ role: z.string().max(200), taskId: idSchema.nullable() }).nullable(),
    pinned: z.boolean(),
    createdAt: msSchema,
    updatedAt: msSchema,
    files: z.array(z.string().max(NOTE_MAX_CHARS)).max(NOTE_MAX_CHARS),
    isOutdated: z.boolean(),
    usedAt: msSchema,
    retiredAt: msSchema.nullable(),
  }),
  /** The file comes as a part of its own, passes `checkPicture` and gets a new id. `seenIn`: a picture that an agent looked at. */
  z
    .strictObject({
      row: z.literal('picture'),
      id: idSchema,
      messageId: idSchema.nullable(),
      taskId: idSchema.nullable(),
      seenIn: idSchema.nullable(),
      type: pictureTypeSchema,
      bytes: z.number().int().positive(),
      createdAt: msSchema.nullable(),
    })
    .refine(({ messageId, taskId, seenIn }) => [messageId, taskId, seenIn].filter(id => id !== null).length === 1, 'A picture belongs to one thing'),
  /** In their order. They get new numbers. Only what the transcripts show is taken from them, never the state of anything. */
  z
    .strictObject({ row: z.literal('event'), event: storedEventSchema })
    .refine(({ event }) => event.projectId !== null, 'Only events of the project'),
]);
export type HandoverRow = z.infer<typeof handoverRowSchema>;

/** What the owner reads before anything of an arrived project may run here. */
export const handoverReviewSchema = z.object({
  handoverId: idSchema,
  projectId: idSchema,
  name: z.string(),
  rootPath: z.string(),
  /** As they were on the other computer. Here the owner chooses them anew. */
  before: z.object(oldChoices),
  rules: z.string(),
  roles: z.array(z.object({ name: roleNameSchema, title: z.string(), instructions: z.string() })),
  /** What would run here. Null when minion.json is broken. */
  config: projectConfigSchema.nullable(),
  /** Accounts of roles that this computer doesn't have. The roles arrived without them. */
  missingAccounts: z.array(z.object({ role: roleNameSchema, provider: providerIdSchema, auth: authKindSchema, alias: z.string() })),
});
export type HandoverReview = z.infer<typeof handoverReviewSchema>;
