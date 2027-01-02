import { z } from 'zod';

/**
 * Ids become folder names, branch names and parts of addresses such as `task:<id>`,
 * so they may not contain separators of any kind.
 */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Not a valid id');
export type Id = z.infer<typeof idSchema>;

/** Epoch milliseconds. Adapters convert other units before a value crosses a boundary. */
export const msSchema = z.number().int().nonnegative();
export type Ms = z.infer<typeof msSchema>;

/** A full commit SHA (SHA-1 or SHA-256 repositories). Never abbreviated: approvals and gate results bind to it. */
export const shaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'Not a full commit SHA');
export type Sha = z.infer<typeof shaSchema>;

/** Text a person or an agent wrote: kept exactly as given, but never blank. */
export const textSchema = (max: number) =>
  z
    .string()
    .max(max)
    .refine(text => text.trim() !== '', 'Must not be empty');

export const providerIdSchema = z.enum(['claude', 'codex']);
export type ProviderId = z.infer<typeof providerIdSchema>;

export const authKindSchema = z.enum(['subscription', 'api_key']);
export type AuthKind = z.infer<typeof authKindSchema>;

export const taskStateSchema = z.enum([
  'ready',
  'running',
  'verifying',
  'review',
  'merging',
  'merged',
  'accepted',
  'needs_owner',
  'cancelled',
  /** Finished without a change, and accepted by the Manager or the owner. Neither checked nor merged, because there was no commit. */
  'closed',
]);
export type TaskState = z.infer<typeof taskStateSchema>;

/**
 * What a task ends in. change: commits, which are checked and end up `merged`. report: a text, which ends up
 * `accepted`. Its agent can only read, whatever its role or the project allows, and nothing is checked or merged.
 */
export const taskKindSchema = z.enum(['change', 'report']);
export type TaskKind = z.infer<typeof taskKindSchema>;

/** It ended well, so whatever waits for it can start. */
export const isTaskDone = (state: TaskState): boolean => state === 'merged' || state === 'accepted' || state === 'closed';
/** Nothing changes it any more. */
export const isTaskOver = (state: TaskState): boolean => isTaskDone(state) || state === 'cancelled';

/**
 * Holds exist only for people and questions. Quota, slots, disk and memory are derived
 * by the scheduler and appear as WaitReasons, never as rows.
 */
export const holdKindSchema = z.enum(['owner_question', 'lead_question', 'owner_testing', 'owner_paused', 'base_blocked']);
export type HoldKind = z.infer<typeof holdKindSchema>;

/** manual: the owner approves every merge. lead: the lead may. auto: passing gates are enough. */
export const mergePolicySchema = z.enum(['manual', 'lead', 'auto']);
export type MergePolicy = z.infer<typeof mergePolicySchema>;

/**
 * Who decides that merged work goes to the remote. ask: the owner, each time. auto: it goes after every merge,
 * and the owner is asked only when commits are among it that MINION didn't make.
 */
export const pushPolicySchema = z.enum(['ask', 'auto']);
export type PushPolicy = z.infer<typeof pushPolicySchema>;

/**
 * Who decides when a turn that writes wants more than its normal tools and folder.
 * ask: the owner. auto: the safety check of the provider's own program, which refuses what it finds risky
 * and leaves to the owner what it can't decide. full: nobody, and there is no sandbox either. In every mode the check of
 * commands stops what looks destructive. What it can't judge goes to the owner, and with full access to the Manager.
 */
export const approvalModeSchema = z.enum(['ask', 'auto', 'full']);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;

/**
 * One choice for everything that could wait for the owner: what agents may do, who merges, and who reviews changes of the settings
 * that checks use. ask: the owner. lead: the Manager and a fresh review. own: nobody, once the checks pass. In each of them the owner alone
 * decides about protected files, what the checks start, and commands that can't be undone.
 */
export const autonomySchema = z.enum(['ask', 'lead', 'own']);
export type Autonomy = z.infer<typeof autonomySchema>;
interface Choices {
  mode: ProjectMode;
  approvalMode: ApprovalMode;
  mergePolicy: MergePolicy;
  leadReviews: boolean;
  freshReview: boolean;
}
/** What each of them sets. With `ask` the Manager may still read results first, as the owner has chosen. */
export const AUTONOMY = {
  ask: { approvalMode: 'ask', mergePolicy: 'manual', freshReview: false },
  lead: { approvalMode: 'auto', mergePolicy: 'lead', leadReviews: true, freshReview: true },
  own: { approvalMode: 'full', mergePolicy: 'auto', leadReviews: true, freshReview: true },
} as const satisfies Record<Autonomy, Partial<Choices>>;
/** Null when the single settings fit none of them. */
export const autonomyOf = (project: Choices): Autonomy | null =>
  autonomySchema.options.find(level => Object.entries(AUTONOMY[level]).every(([name, value]) => project[name as keyof Choices] === value)) ?? null;

export const gatePhaseSchema = z.enum(['verify', 'merge']);
export type GatePhase = z.infer<typeof gatePhaseSchema>;

export const gateStatusSchema = z.enum(['running', 'passed', 'failed', 'timeout', 'aborted']);
export type GateStatus = z.infer<typeof gateStatusSchema>;

export const approvalStatusSchema = z.enum(['pending', 'allowed', 'denied', 'expired']);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const accountStatusSchema = z.enum(['signed_out', 'signing_in', 'ready', 'expired']);
export type AccountStatus = z.infer<typeof accountStatusSchema>;

/**
 * Whether write turns are contained on this account.
 * `needs_setup`: Codex on Windows would silently run read-only, so write turns must not start.
 * `not_applicable`: this provider has no sandbox here; approval prompts are the protection.
 */
export const sandboxStateSchema = z.enum(['ready', 'needs_setup', 'not_applicable']);
export type SandboxState = z.infer<typeof sandboxStateSchema>;

export const roleAccessSchema = z.enum(['read', 'write']);
export type RoleAccess = z.infer<typeof roleAccessSchema>;

export const turnStateSchema = z.enum(['running', 'ok', 'error', 'limit', 'interrupted']);
export type TurnState = z.infer<typeof turnStateSchema>;
export const turnOutcomeSchema = turnStateSchema.exclude(['running']);
export type TurnOutcome = z.infer<typeof turnOutcomeSchema>;

/**
 * What a failed turn means for the task and the account:
 * auth -> account `expired`; overloaded -> back off (not a quota limit);
 * context_full, session_lost -> new session from the handoff; sandbox -> account needs setup.
 */
export const errorKindSchema = z.enum(['auth', 'overloaded', 'context_full', 'session_lost', 'sandbox', 'process', 'other']);
export type ErrorKind = z.infer<typeof errorKindSchema>;

/**
 * Tokens as every provider's adapter reports them, so that their numbers can be compared and added.
 * What went to the model is the sum of the first three: no token is in two of them.
 */
export const tokenUseSchema = z.object({
  /** Neither read from the cache nor written to it. A provider whose own number includes those has them taken off. */
  inputTokens: z.number().int().nonnegative(),
  /** Read from the cache. */
  cachedTokens: z.number().int().nonnegative(),
  /** Written to the cache. 0 for a provider that doesn't report it: such tokens are then in `inputTokens`. */
  cacheWriteTokens: z.number().int().nonnegative(),
  /** With what the model thought, where the provider counts that. */
  outputTokens: z.number().int().nonnegative(),
});
export type TokenUse = z.infer<typeof tokenUseSchema>;

/**
 * One kind of thing in a conversation. `used` takes room. `buffer` is kept free for summing up and `free` is
 * what is left. `deferred` is loaded only when it is needed, so it takes no room and is in no total.
 */
export const contextPartSchema = z.object({
  /** The provider's stable name, such as `mcp_tools`. Null when it gave none. */
  id: z.string().nullable(),
  kind: z.enum(['used', 'free', 'buffer', 'deferred']),
  /** What the provider calls it, for an `id` that we don't know. */
  name: z.string(),
  /** In tokens, as for `items`. */
  size: z.number().int().nonnegative(),
  /** The single tools, skills or files, the largest first. From outside, so the adapter limits them. */
  items: z.array(z.object({ name: z.string(), size: z.number().int().nonnegative() })).optional(),
  /** How many there are. More than `items` when that was cut. */
  itemCount: z.number().int().positive().optional(),
});
export type ContextPart = z.infer<typeof contextPartSchema>;

/**
 * How full a conversation is: what the last request told the model and what it answered. The size as
 * it stands, never a sum over requests or turns.
 */
export const contextUseSchema = z.object({
  /** Null: the provider did not say. */
  used: z.number().int().positive().nullable(),
  /** The room the model has, in the same tokens. Null: the provider did not say. */
  window: z.number().int().positive().nullable(),
  /** What it is made of. Left out when the provider only named the total. Everything below is, for older sessions, too. */
  parts: z.array(contextPartSchema).optional(),
  /** The size at which the provider sums the conversation up by itself. */
  compactAt: z.number().int().positive().optional(),
  /** The end of the turn that these numbers are from. */
  at: msSchema.optional(),
  /** When it was last summed up. */
  compactedAt: msSchema.optional(),
});
export type ContextUse = z.infer<typeof contextUseSchema>;

/**
 * Stored data chosen by the daemon when it writes the message. Never parsed out of the text.
 * needs_review: about a task that waits for a review or merge approval. failed: about a failed
 * task, turn or gate. update: everything else from an agent. Null: owner and system messages
 * that are neither.
 */
export const messageBadgeSchema = z.enum(['update', 'needs_review', 'failed']).nullable();
export type MessageBadge = z.infer<typeof messageBadgeSchema>;

/** Lower-case so that a role can't exist twice in two spellings. */
export const roleNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Use lower-case letters, digits and dashes');
export const LEAD_ROLE = 'lead';
/**
 * The agent that the owner works with directly, without a team. It is stored like a role, because it has
 * accounts and a conversation like one, but it is no member of the team: `Reader.roles` leaves it out,
 * and it gets no tasks.
 */
export const DIRECT_ROLE = 'direct-agent';

/**
 * Judges a finished change: in place of the owner when it touches what the checks run with, otherwise in place of the Manager, whose own
 * conversation stays short that way. Each time in a new conversation that is given only
 * the task and its commit, so that nobody it has worked with can talk it into anything. It uses the accounts of the Manager,
 * and like DIRECT_ROLE it is no member of the team.
 */
export const REVIEWER_ROLE = 'fresh-review-agent';
/** Names that no member of a team can have. */
export const OWN_ROLES: readonly string[] = [DIRECT_ROLE, REVIEWER_ROLE];

/** Who answers in the chat of a project: the Manager of its team, or one agent that does the work itself. */
export const projectModeSchema = z.enum(['team', 'direct']);
export type ProjectMode = z.infer<typeof projectModeSchema>;

/**
 * Where a message goes. Addresses name a role in the work, not a session, so a message
 * survives the session being replaced. `lead` is the lead of the message's project, `role:<name>`
 * the conversation with one of its other roles, which has no task and only reads. That of DIRECT_ROLE
 * is the one that also changes files.
 */
const taskAddressSchema = z.templateLiteral(['task:', idSchema]);
const roleAddressSchema = z
  .templateLiteral(['role:', roleNameSchema])
  // The Manager would otherwise have two addresses, and a second conversation behind one of them.
  .refine(address => address !== `role:${LEAD_ROLE}`, 'The address of the Manager is "lead"');
export const agentAddressSchema = z.union([z.literal('lead'), taskAddressSchema, roleAddressSchema]);
export type AgentAddress = z.infer<typeof agentAddressSchema>;
export const recipientSchema = z.union([z.literal('owner'), agentAddressSchema]);
export type Recipient = z.infer<typeof recipientSchema>;
export const senderSchema = z.union([z.literal('system'), recipientSchema]);
export type Sender = z.infer<typeof senderSchema>;

export const taskAddress = (taskId: Id): `task:${string}` => `task:${taskId}`;
export const taskIdOf = (address: Sender): Id | null => (address.startsWith('task:') ? address.slice(5) : null);
export const roleAddress = (role: string): AgentAddress => (role === LEAD_ROLE ? 'lead' : `role:${role}`);
/** The role whose conversation this is. Null for everybody else, the Manager included. */
export const roleOf = (address: Sender): string | null => (address.startsWith('role:') ? address.slice(5) : null);

/** How the app's note to an agent begins when the owner goes on with an ended chat. The page folds what follows its first line. */
export const WENT_BACK = 'The owner went back to an earlier chat';

const ANSWER = 'answer:';
/** The key of the message that answers a question. An answer goes on with a goal, any other message of the owner starts one. */
export const answerKey = (questionId: Id): string => `${ANSWER}${questionId}`;
export const isAnswerKey = (key: string): boolean => key.startsWith(ANSWER);
/**
 * Whether the owner can still change a message. Not once a turn had it, even one that failed: its agent may
 * have read it. Nor an answer, because the question it belongs to is settled with that text.
 */
export const isEditable = (message: { sender: string; idempotencyKey: string; deliveredTurn: Id | null; attempts: number }): boolean =>
  message.sender === 'owner' && message.deliveredTurn === null && message.attempts === 0 && !isAnswerKey(message.idempotencyKey);
/** Of the message that carries a question to an agent. One that nobody has read is taken back when somebody else answers. */
export const askedKey = (questionId: Id): string => `asked:${questionId}`;

/** `REVIEW_KEY` and an id: the key of a request to the Manager to review a task. */
export const REVIEW_KEY = 'review:';

/** `REQUEST_KEY` and the id of the approval: the key of what asks the Manager about a command. A worker stands still meanwhile, so it is read first. */
export const REQUEST_KEY = 'request:';

/**
 * lead: the Manager. worker: works on a task. adviser: the conversation with another role, without a task.
 * direct: works for the owner in the project's own folder, without a task and without a team. reviewer: see REVIEWER_ROLE.
 */
export type AgentRole = 'lead' | 'worker' | 'adviser' | 'direct' | 'reviewer';
/** The only way to tell them apart: a session without a task isn't always the Manager's. */
export const agentRoleOf = ({ taskId, role }: { taskId: Id | null; role: string }): AgentRole =>
  taskId !== null ? 'worker' : role === LEAD_ROLE ? 'lead' : role === DIRECT_ROLE ? 'direct' : role === REVIEWER_ROLE ? 'reviewer' : 'adviser';
export const addressOf = ({ taskId, role }: { taskId: Id | null; role: string }): AgentAddress =>
  taskId !== null ? taskAddress(taskId) : roleAddress(role);
