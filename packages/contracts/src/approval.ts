import { z } from 'zod';
import { commandShellSchema } from './commands.ts';
import { approvalStatusSchema, idSchema, msSchema, shaSchema } from './common.ts';
import { dangerSchema } from './danger.ts';
import { pushListSchema, pushRemoteSchema, pushWhySchema } from './push.ts';

const command = z.object({
  kind: z.literal('command'),
  command: z.string(),
  /** Where it runs, which can be another folder than the one the turn started in. */
  cwd: z.string().nullable(),
  /** Left out when the text isn't all there is to it, such as a command that also asks to leave the sandbox. */
  shell: commandShellSchema.optional(),
  /**
   * What the check of commands found. Such a command waits in every mode, and no rule may answer for it: for the owner, or
   * as `LeadPart` says for the Manager. Left out: nothing.
   */
  danger: dangerSchema.optional(),
  /** What the agent says it is for. Nobody has checked it. */
  says: z.string().optional(),
});

/** Everything in here can be written by an agent. Show it as plain text, never as markup. */
const turnDetails = [
  z.object({
    kind: z.literal('file_change'),
    files: z.array(z.object({ path: z.string(), diff: z.string().nullable() })),
  }),
  z.object({ kind: z.literal('tool'), name: z.string(), input: z.unknown() }),
] as const;

/** What a provider can ask permission for while a turn runs. */
export const turnApprovalDetailSchema = z.discriminatedUnion('kind', [command, ...turnDetails]);
export type TurnApprovalDetail = z.infer<typeof turnApprovalDetailSchema>;

export const approvalDetailSchema = z.discriminatedUnion('kind', [
  /** `canRemember`: the owner may allow it for good, on this PC. Decided by the daemon. */
  command.extend({ canRemember: z.boolean().optional() }),
  ...turnDetails,
  z.object({
    kind: z.literal('merge'),
    /** The approval counts for this commit only. */
    headSha: shaSchema,
    /** Null when the lead didn't recommend the merge, empty when it did without a note. */
    recommendation: z.string().nullable(),
  }),
  /** Allowed, exactly these commits go online. */
  pushListSchema.extend({
    kind: z.literal('push'),
    headSha: shaSchema,
    remote: pushRemoteSchema,
    why: pushWhySchema,
    /** In the Manager's words. */
    reason: z.string().nullable(),
  }),
]);
export type ApprovalDetail = z.infer<typeof approvalDetailSchema>;
export type ApprovalKind = ApprovalDetail['kind'];

/**
 * The Manager's part in a request that came to it first: a command of a worker, unless the project says that the owner is asked, and
 * never one that is dangerous for certain. The owner can answer it all the time.
 */
export const leadPartSchema = z.object({
  /**
   * asked: it is the Manager's turn, and the owner isn't bothered with it. Still so when it is decided: somebody else was quicker.
   * passed_on: it left the decision to the owner. no_answer: it can't work or took too long, so the owner has it now too.
   */
  did: z.enum(['asked', 'allowed', 'denied', 'passed_on', 'no_answer']),
  /** In the Manager's words, with what it did. */
  reason: z.string().nullable(),
});
export type LeadPart = z.infer<typeof leadPartSchema>;

export const approvalViewSchema = z
  .object({
    id: idSchema,
    projectId: idSchema,
    turnId: idSchema.nullable(),
    taskId: idSchema.nullable(),
    title: z.string(),
    detail: approvalDetailSchema,
    status: approvalStatusSchema,
    createdAt: msSchema,
    decidedAt: msSchema.nullable(),
    /** Left out: the Manager has no part in it. Unless it says `allowed` or `denied`, or nobody answered, the owner decided what is decided. */
    lead: leadPartSchema.optional(),
    /** Only in a task, once the owner has the request: when it is declined by itself. Left out: it waits for ever, as in a chat with the owner. */
    ownerUntil: msSchema.optional(),
    /** It was declined because that time was over. */
    unanswered: z.literal(true).optional(),
    /** The helper that asks. Left out: this computer. */
    machineId: idSchema.optional(),
  })
  .refine(a => (a.detail.kind === 'push' ? a.turnId === null && a.taskId === null : a.detail.kind === 'merge' ? a.turnId === null && a.taskId !== null : a.turnId !== null), {
    message: 'Merge approvals belong to a task, those of a push to neither task nor turn, all others to a turn',
  });
export type ApprovalView = z.infer<typeof approvalViewSchema>;

/** It waits for the Manager, so the owner has nothing to do yet. */
export const isWithLead = ({ status, lead }: Pick<ApprovalView, 'status' | 'lead'>): boolean => status === 'pending' && lead?.did === 'asked';
