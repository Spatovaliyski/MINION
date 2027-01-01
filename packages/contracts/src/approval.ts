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
  /** What the check of commands found. Such a command waits for the owner in every mode, and no rule may answer for it. Left out: nothing. */
  danger: dangerSchema.optional(),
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
    /** The helper that asks. Left out: this computer. */
    machineId: idSchema.optional(),
  })
  .refine(a => (a.detail.kind === 'push' ? a.turnId === null && a.taskId === null : a.detail.kind === 'merge' ? a.turnId === null && a.taskId !== null : a.turnId !== null), {
    message: 'Merge approvals belong to a task, those of a push to neither task nor turn, all others to a turn',
  });
export type ApprovalView = z.infer<typeof approvalViewSchema>;
