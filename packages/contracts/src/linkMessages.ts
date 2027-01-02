import { z } from 'zod';
import { turnApprovalDetailSchema } from './approval.ts';
import { authKindSchema, contextUseSchema, errorKindSchema, gateStatusSchema, idSchema, msSchema, providerIdSchema, roleNameSchema, sandboxStateSchema, shaSchema, tokenUseSchema } from './common.ts';
import { gateDefSchema } from './gates.ts';
import { accountKeySchema, handoverProblemSchema, linkAddressSchema, linkVersionSchema, machineLoadSchema, machineNameSchema, machineSystemSchema, offerSchema, pairingProblemSchema, plainNameSchema } from './link.ts';
import { LINK_MAX_ASK_BYTES, LINK_MAX_BINARY_BYTES, LINK_MAX_FRAME_BYTES, LINK_MAX_RETURNED_COMMITS, MAX_PICTURE_BYTES, MAX_TURN_PICTURES } from './limits.ts';
import { mayCall, toolNames, type ToolName } from './mcp.ts';
import { effortSchema, modelInfoSchema, turnSetupSchema } from './models.ts';
import { pictureTypeSchema } from './pictures.ts';
import { quotaWindowSchema } from './quota.ts';
import { MAX_TODO_RAW_CHARS, MAX_TODO_STEPS, todoStateSchema } from './todo.ts';

/**
 * All that two linked computers can say to each other. This list is closed, and it is the whole right of a linked
 * computer: it is no device and can call no HTTP route. What isn't here it can't ask for, such as approving, merging,
 * pushing, settings or another project.
 *
 * A frame on the wire: 4 bytes length, 1 byte kind (LINK_FRAME), then the body.
 */

/** Of the frames and messages. Both computers need the same version of MINION as well, see `readLinkMessage`. */
export const LINK_PROTOCOL = 1;
export const LINK_FRAME = { json: 1, binary: 2 } as const;
/** Before somebody is known to run the same version, which includes strangers who pair. */
export const LINK_MAX_GREETING_BYTES = 16 * 1024;
/** Of a project and of a role, as others get them. `plainNameOf` makes an own one fit. */
export const MAX_SHARED_NAME = 200;
export const MAX_SHARED_TITLE = 40;
/** Of a task, for the page of the helper. */
export const MAX_SHARED_TASK_TITLE = 200;
/** Of one helper for one main. */
export const LINK_MAX_OPEN_JOBS = 16;

/**
 * As what a computer speaks. main, helper: of the project that the job belongs to. old_main, new_main: of a handover.
 * pair_shows, pair_types: not linked yet; one shows the code and the other one types it.
 */
export const linkSideSchema = z.enum(['main', 'helper', 'old_main', 'new_main', 'pair_shows', 'pair_types']);
export type LinkSide = z.infer<typeof linkSideSchema>;
const LINKED = ['main', 'helper', 'old_main', 'new_main'] as const satisfies readonly LinkSide[];

interface LinkMessageDef<B extends z.ZodObject = z.ZodObject> {
  from: readonly LinkSide[];
  body: B;
  /** When it is allowed without the same version on both sides. always: also with another protocol, to be able to say so. */
  early?: 'always' | 'pairing';
  /** `bytes` bytes follow in exactly one binary frame, before any other frame. */
  isBinary?: true;
  /** Left out: LINK_MAX_FRAME_BYTES. */
  maxBytes?: number;
}
const message = <const D extends LinkMessageDef>(def: D): D => def;

// Parts -------------------------------------------------------------------

const count = z.number().int().nonnegative();
const epoch = z.number().int().positive();
const hex32 = z.string().regex(/^[0-9a-f]{64}$/);
/** Readable text of the other side. Shown as plain text, never given to an agent as an instruction. */
const note = z.string().max(4000);
/** Checked again with `requireBranch` where it is used. */
const branch = z.string().min(1).max(200);
const gateName = gateDefSchema.shape.name;
const haves = z.array(shaSchema).max(2000);

/**
 * Every message about a job names it. The receiver looks it up by the computer of the connection and `jobId`
 * together, and answers `job.gone` for an unknown one and for one of somebody else alike. An old `epoch`, or a `seq` that
 * isn't above the last one, is dropped. Each side counts its own `seq`.
 */
const job = { jobId: idSchema, epoch, seq: z.number().int().positive() };
const handover = { handoverId: idSchema };
const piece = { bytes: z.number().int().min(1).max(LINK_MAX_BINARY_BYTES), isLast: z.boolean() };

/** Of a file in the working folder, with `/`. Never leads out of it or into Git's own folder, on any system. */
export const linkFilePathSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(path => !/[\\:\p{C}]/u.test(path), 'Not a plain path')
  .refine(path => path.split('/').every(part => part !== '' && !/[. ]$/.test(part) && !/^(?:\.git|git~\d+)$/i.test(part)), 'Not a path inside the folder');

/** What a helper must know of a piece of work to decide whether it lends for it. */
export const offeredWorkSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('check') }),
  z.strictObject({
    kind: z.enum(['report', 'change']),
    taskId: idSchema,
    role: roleNameSchema,
    accountKey: accountKeySchema,
    /** Only so that the owner of the helper sees what runs there. Decides nothing. */
    title: plainNameSchema(MAX_SHARED_TASK_TITLE).optional(),
  }),
]);
export type OfferedWork = z.infer<typeof offeredWorkSchema>;

/** foreign: made on a third computer and not approved. full: without a sandbox, and not lent for that. Every one leaves the work with the main. */
export const jobRefusalSchema = z.enum(['lending', 'role', 'slots', 'account', 'full', 'foreign', 'project', 'disk', 'program', 'sandbox', 'busy']);
export type JobRefusal = z.infer<typeof jobRefusalSchema>;

/** commits: they did not arrive as they should. config: another minion.json than the main has. */
export const jobProblemSchema = z.enum(['commits', 'config', 'setup', 'disk', 'stopped', 'failed']);
export type JobProblem = z.infer<typeof jobProblemSchema>;
const failure = { problem: jobProblemSchema, note };

const MAX_COUNTED = 10_000_000_000;
const tokens = count.max(MAX_COUNTED);
const doneShape = {
  type: z.literal('done'),
  text: z.string(),
  sessionCostUsd: z.number().nonnegative().max(1_000_000).optional(),
  usage: z.strictObject({ inputTokens: tokens, cachedTokens: tokens, cacheWriteTokens: tokens, outputTokens: tokens } satisfies Record<keyof typeof tokenUseSchema.shape, z.ZodType>).optional(),
  context: contextUseSchema.omit({ at: true, compactedAt: true }).extend({ used: z.number().int().positive().max(MAX_COUNTED) }).nullable().optional(),
  compactedAt: msSchema.optional(),
};

/**
 * `AgentEvent` as it comes from a helper. A `session` has no `ref`: that one stays there, and the main's own id of the
 * session stands for it. A picture is only its size here. Its file came before, as `turn.picture`, because a path of the other side
 * would be read on this one.
 */
export const agentEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('session') }),
  z.strictObject({ type: z.literal('using'), ...turnSetupSchema.shape.reported.unwrap().shape }),
  z.strictObject({ type: z.literal('text_delta'), block: z.string().max(200), text: z.string() }),
  z.strictObject({ type: z.literal('text'), block: z.string().max(200), text: z.string() }),
  z.strictObject({
    type: z.literal('tool'),
    callId: z.string().max(200),
    name: z.string().max(200),
    summary: z.string().max(10_000),
    phase: z.enum(['start', 'end']),
    ok: z.boolean().optional(),
    picture: z.strictObject({ bytes: z.number().int().positive().max(MAX_PICTURE_BYTES) }).optional(),
    skills: z.array(z.string().max(200)).max(50).optional(),
  }),
  z.strictObject({
    type: z.literal('todo'),
    steps: z.array(z.strictObject({ text: z.string().max(MAX_TODO_RAW_CHARS), state: todoStateSchema })).max(MAX_TODO_STEPS),
    usage: tokenUseSchema.optional(),
  }),
  /** Of the account on that helper. Never changes what is known of the main's own. */
  z.strictObject({ type: z.literal('quota'), windows: z.array(quotaWindowSchema).max(50) }),
  z.strictObject({ type: z.literal('alive') }),
  z.discriminatedUnion('outcome', [
    z.strictObject({ ...doneShape, outcome: z.literal('ok') }),
    z.strictObject({ ...doneShape, outcome: z.literal('limit'), resetsAt: msSchema.nullable(), model: z.string().max(100).nullable() }),
    z.strictObject({ ...doneShape, outcome: z.literal('error'), kind: errorKindSchema, retryAfterMs: count.optional() }),
    z.strictObject({ ...doneShape, outcome: z.literal('interrupted') }),
  ]),
]);
export type LinkAgentEvent = z.infer<typeof agentEventSchema>;

const workerTools = toolNames.filter(name => mayCall('worker', name)) as [ToolName, ...ToolName[]];
/** Only what a worker may call. The main then decides as for a worker of its own. */
export const linkToolSchema = z.enum(workerTools);

/** An account as its helper reports it. Counts only for work on that helper. */
export const offeredAccountSchema = z.strictObject({
  accountKey: accountKeySchema,
  provider: providerIdSchema,
  auth: authKindSchema,
  signedIn: z.boolean(),
  canWrite: z.boolean(),
  sandbox: sandboxStateSchema,
  limitedUntil: msSchema.nullable(),
  models: z.array(modelInfoSchema).max(100),
  readings: z.array(quotaWindowSchema.extend({ observedAt: msSchema })).max(50),
});
export type OfferedAccount = z.infer<typeof offeredAccountSchema>;

/**
 * Proof that the old main gave a project up. Signed with the key of the old main: SHA-256 of 'minion-handover-1', handoverId,
 * projectId, old pin, new pin, epoch and digest. The pins are not named here: a receiver tries those it knows,
 * and learns of no computer that it isn't linked to. Proves who is main and grants nothing.
 */
export const handoverReleaseSchema = z.strictObject({
  handoverId: idSchema,
  projectId: idSchema,
  /** The one of the new main. */
  epoch,
  /** Of all that was handed over. */
  digest: hex32,
  /** In base64. */
  signature: z.base64().min(1).max(500),
});
export type HandoverRelease = z.infer<typeof handoverReleaseSchema>;

// The list ----------------------------------------------------------------

export const linkMessages = {
  // The link itself. These three are the only ones for another version, and they ignore fields they don't know.
  hello: message({
    from: LINKED,
    early: 'always',
    body: z.object({
      version: linkVersionSchema,
      name: machineNameSchema,
      system: machineSystemSchema,
      /** Where it can be reached now. */
      addresses: z.array(linkAddressSchema).max(20),
      /**
       * Made anew at each start, and another one for each linked computer. Two connections with one key are the same computer on two
       * ways when this is equal. When it isn't and both are alive, somebody has copied the key. If all heard the same one, each of
       * them could use a copied key at the others without being noticed.
       */
      instance: z.string().regex(/^[0-9a-f]{32}$/),
    }),
  }),
  error: message({
    from: linkSideSchema.options,
    early: 'always',
    body: z.object({ code: z.enum(['forbidden', 'invalid', 'too_large', 'unknown', 'version', 'busy']) }),
  }),
  /** Deletes the link on both sides. */
  unlink: message({ from: LINKED, early: 'always', body: z.object({}) }),
  ping: message({ from: LINKED, body: z.strictObject({}) }),
  pong: message({ from: LINKED, body: z.strictObject({}) }),

  // Pairing, in this order ----------------------------------------------------
  /** `commitment`: SHA-256 of 'minion-link-commit', the nonce and the own pin. `codeProof`: an HMAC with the code. Uses the code up when it is right. */
  'pair.commit': message({
    from: ['pair_types'],
    early: 'pairing',
    body: z.strictObject({ commitment: hex32, codeProof: hex32, name: machineNameSchema, version: linkVersionSchema, system: machineSystemSchema }),
  }),
  'pair.nonce': message({
    from: ['pair_shows'],
    early: 'pairing',
    body: z.strictObject({ nonce: hex32, name: machineNameSchema, version: linkVersionSchema, system: machineSystemSchema }),
  }),
  'pair.reveal': message({ from: ['pair_types'], early: 'pairing', body: z.strictObject({ nonce: hex32 }) }),
  /** From the one that shows the code first. Only then is the number shown anywhere. */
  'pair.proof': message({ from: ['pair_shows', 'pair_types'], early: 'pairing', body: z.strictObject({ proof: hex32 }) }),
  /** The owner said yes on that side. Nothing is stored before both did. */
  'pair.confirm': message({ from: ['pair_shows', 'pair_types'], early: 'pairing', body: z.strictObject({}) }),
  'pair.cancel': message({ from: ['pair_shows', 'pair_types'], early: 'pairing', body: z.strictObject({ problem: pairingProblemSchema }) }),

  // What they have for each other ---------------------------------------------
  /** Again after every change. Names nothing of other mains but that there are some. */
  offer: message({
    from: ['helper'],
    body: z.strictObject({ ...offerSchema.shape, accounts: z.array(offeredAccountSchema).max(50) }),
  }),
  /** Every LINK_LOAD_MS, whichever of the two lends something. Kept in memory only. */
  load: message({ from: LINKED, body: machineLoadSchema }),
  /** The projects that are shared with this very helper, all of them. Names no other helper. */
  projects: message({
    from: ['main'],
    body: z.strictObject({
      projects: z
        .array(z.strictObject({ projectId: idSchema, name: plainNameSchema(MAX_SHARED_NAME), mainEpoch: epoch, roles: z.array(z.strictObject({ name: roleNameSchema, title: plainNameSchema(MAX_SHARED_TITLE) })).max(100) }))
        .max(200),
    }),
  }),
  /**
   * After connecting: the projects that both have to do with and that the sender is main of. Counts only with releases that
   * lead back to a main the receiver knew, the oldest first. None for a project that was never handed over.
   */
  mains: message({
    from: LINKED,
    body: z.strictObject({ mains: z.array(z.strictObject({ projectId: idSchema, epoch, releases: z.array(handoverReleaseSchema).max(50) })).max(200) }),
  }),
  /** Delete the copy and end its jobs. Sent at each connection until it is confirmed. moved: not where to. */
  'project.forget': message({ from: ['main', 'old_main'], body: z.strictObject({ projectId: idSchema, mainEpoch: epoch, why: z.enum(['unshared', 'removed', 'moved']) }) }),
  'project.forgotten': message({ from: ['helper'], body: z.strictObject({ projectId: idSchema, mainEpoch: epoch }) }),
  /** The task is over or went elsewhere: delete its folder and its conversation. */
  'task.forget': message({ from: ['main'], body: z.strictObject({ projectId: idSchema, taskId: idSchema, epoch }) }),
  'task.forgotten': message({ from: ['helper'], body: z.strictObject({ projectId: idSchema, taskId: idSchema, epoch }) }),

  // Jobs ----------------------------------------------------------------------
  'job.offer': message({
    from: ['main'],
    body: z.strictObject({
      ...job,
      projectId: idSchema,
      mainEpoch: epoch,
      work: offeredWorkSchema,
      /** It has commits of a third computer that nobody has approved. */
      foreign: z.boolean(),
      /** An agent works on it without a sandbox, because the project has the approval mode `full`. Never for a check, which has no agent. */
      full: z.boolean(),
    }),
  }),
  'job.accepted': message({ from: ['helper'], body: z.strictObject({ ...job }) }),
  'job.refused': message({ from: ['helper'], body: z.strictObject({ ...job, why: jobRefusalSchema }) }),
  /** Ends it, whatever it is doing. */
  'job.cancel': message({ from: ['main'], body: z.strictObject({ ...job }) }),
  /** Nothing of it runs any more, and its slot is free. */
  'job.released': message({ from: ['helper'], body: z.strictObject({ ...job }) }),
  /** All up to this `seq` of the other side has arrived. */
  ack: message({ from: ['main', 'helper'], body: z.strictObject({ ...job }) }),
  /**
   * At each connection, also with none: all jobs that the helper still has. The main takes every other check that was under way for lost.
   * `acked`: the last `seq` of the main that arrived.
   */
  resume: message({ from: ['helper'], body: z.strictObject({ jobs: z.array(z.strictObject({ jobId: idSchema, epoch, acked: count })).max(LINK_MAX_OPEN_JOBS) }) }),
  /** `from`: the first `seq` of the helper that is missing. */
  'job.go': message({ from: ['main'], body: z.strictObject({ jobId: idSchema, epoch, from: z.number().int().positive() }) }),
  /** The same for a job that is over, never was, or belongs to somebody else. */
  'job.gone': message({ from: ['main', 'helper'], body: z.strictObject({ jobId: idSchema, epoch }) }),

  // Commits ---------------------------------------------------------------------
  /** `head`: the work so far of the task, or what is to be checked. Null: it starts from `base`. */
  'sync.want': message({ from: ['main'], body: z.strictObject({ ...job, baseBranch: branch, base: shaSchema, head: shaSchema.nullable() }) }),
  /** The main uses only ancestors of the base from it, and doesn't say which others it knows. */
  'sync.have': message({ from: ['helper'], body: z.strictObject({ ...job, have: haves }) }),
  'sync.ready': message({ from: ['helper'], body: z.strictObject({ ...job }) }),
  'sync.failed': message({ from: ['helper'], body: z.strictObject({ ...job, ...failure }) }),
  /** One pack at a time. From a helper only as the answer to `commit`, and never with a name for the branch. */
  'pack.begin': message({ from: ['main', 'helper'], body: z.strictObject({ ...job, head: shaSchema, commits: z.number().int().positive().max(LINK_MAX_RETURNED_COMMITS).optional() }) }),
  'pack.chunk': message({ from: ['main', 'helper'], isBinary: true, body: z.strictObject({ ...job, ...piece }) }),
  'pack.end': message({ from: ['main', 'helper'], body: z.strictObject({ ...job, bytes: count, sha256: hex32 }) }),

  // A task ------------------------------------------------------------------------
  /** One ignored file, in pieces, before `prepare` or `check.run`. Only when the owner turned that on for this project and helper. */
  'prepare.file': message({ from: ['main'], isBinary: true, body: z.strictObject({ ...job, path: linkFilePathSchema, ...piece }) }),
  prepare: message({ from: ['main'], body: z.strictObject({ ...job, base: shaSchema, branch, configHash: z.string().min(1).max(200) }) }),
  'prepare.done': message({ from: ['helper'], body: z.strictObject({ ...job }) }),
  'prepare.failed': message({ from: ['helper'], body: z.strictObject({ ...job, ...failure }) }),
  /** One picture of the prompt, in pieces, before `turn.start`. */
  'turn.image': message({
    from: ['main'],
    isBinary: true,
    body: z.strictObject({ ...job, index: count.max(MAX_TURN_PICTURES - 1), type: pictureTypeSchema, ...piece }),
  }),
  /** The helper adds the folder, the environment and its own token for the tools. No sign-in and no path is ever in it. */
  'turn.start': message({
    from: ['main'],
    body: z.strictObject({
      ...job,
      turnId: idSchema,
      /** The main's own id. The helper knows which conversation of its provider it stands for, and refuses one of another main or task. */
      sessionId: idSchema,
      resume: z.boolean(),
      accountKey: accountKeySchema,
      prompt: z.string(),
      instructions: z.string(),
      images: count.max(MAX_TURN_PICTURES),
      model: z.string().min(1).max(100).nullable(),
      effort: effortSchema.nullable(),
      access: z.enum(['read', 'write', 'full']),
      isAutoReviewed: z.boolean(),
      hasTodo: z.boolean(),
      tools: z.array(linkToolSchema),
    }),
  }),
  'turn.event': message({ from: ['helper'], body: z.strictObject({ ...job, turnId: idSchema, event: agentEventSchema }) }),
  /** A picture that the agent looked at, in pieces, before the `end` of that tool. */
  'turn.picture': message({ from: ['helper'], isBinary: true, body: z.strictObject({ ...job, turnId: idSchema, callId: z.string().max(200), ...piece }) }),
  /** The agent wants something that needs a yes. Never a merge or a push. */
  'turn.ask': message({
    from: ['helper'],
    maxBytes: LINK_MAX_ASK_BYTES,
    body: z.strictObject({ ...job, turnId: idSchema, askId: idSchema, title: z.string().max(500), detail: turnApprovalDetailSchema }),
  }),
  /** The agent no longer waits for the answer. */
  'turn.askGone': message({ from: ['helper'], body: z.strictObject({ ...job, turnId: idSchema, askId: idSchema }) }),
  /** `refused`: only with `deny`. What the agent is told when it wasn't simply the owner who said no. */
  'turn.answer': message({ from: ['main'], body: z.strictObject({ ...job, turnId: idSchema, askId: idSchema, decision: z.enum(['allow', 'deny']), refused: z.string().max(20_000).optional() }) }),
  /** `args` as the agent wrote them. The main checks them, and takes who calls from its own job and never from here. */
  'turn.tool': message({
    from: ['helper'],
    maxBytes: LINK_MAX_ASK_BYTES,
    body: z.strictObject({ ...job, turnId: idSchema, requestId: z.string().min(1).max(200), name: linkToolSchema, args: z.record(z.string(), z.unknown()) }),
  }),
  /** `text`: what the agent reads. Names no other helper. */
  'turn.toolResult': message({ from: ['main'], body: z.strictObject({ ...job, turnId: idSchema, requestId: z.string().min(1).max(200), ok: z.boolean(), text: z.string() }) }),
  'turn.stop': message({ from: ['main'], body: z.strictObject({ ...job, turnId: idSchema }) }),
  commit: message({ from: ['main'], body: z.strictObject({ ...job, message: z.string().min(1).max(20_000) }) }),
  /** After its pack. Null: nothing was changed. */
  'commit.done': message({ from: ['helper'], body: z.strictObject({ ...job, head: shaSchema.nullable() }) }),
  'commit.failed': message({ from: ['helper'], body: z.strictObject({ ...job, ...failure }) }),

  // Checks ------------------------------------------------------------------------
  'check.run': message({
    from: ['main'],
    body: z.strictObject({ ...job, sha: shaSchema, base: shaSchema, configHash: z.string().min(1).max(200), gates: z.array(gateName).min(1).max(20) }),
  }),
  /** `running` when it begins, then its result. Without a time: the main takes its own. Counts once for each gate that was asked for, and never for a merge. */
  'check.gate': message({
    from: ['helper'],
    body: z
      .strictObject({ ...job, gate: gateName, status: gateStatusSchema, exitCode: z.number().int().nullable(), tail: z.string().max(100_000) })
      .refine(({ status, exitCode }) => status !== 'passed' || exitCode === 0, 'Only exit code 0 is a pass'),
  }),
  /** What the gate printed, before its result. At most LINK_MAX_LOG_BYTES. */
  'check.log': message({ from: ['helper'], isBinary: true, body: z.strictObject({ ...job, gate: gateName, ...piece }) }),
  /**
   * All that was asked has an answer, or was left out after a gate that changed the folder. `failure`: why gates could not run at all.
   * `setup`: the setup command of the project fails with this work, and not without it.
   */
  'check.done': message({ from: ['helper'], body: z.strictObject({ ...job, failure: z.strictObject(failure).nullable() }) }),
  'check.stop': message({ from: ['main'], body: z.strictObject({ ...job }) }),

  // Handover ------------------------------------------------------------------------
  'handover.propose': message({ from: ['old_main'], body: z.strictObject({ ...handover, projectId: idSchema, name: plainNameSchema(MAX_SHARED_NAME), mainEpoch: epoch }) }),
  /** `have`: commits that its folder has already. */
  'handover.accept': message({ from: ['new_main'], body: z.strictObject({ ...handover, have: haves }) }),
  /** From either side, until `handover.release`. After that it does nothing. */
  'handover.cancel': message({ from: ['old_main', 'new_main'], body: z.strictObject({ ...handover, problem: handoverProblemSchema }) }),
  /** All heads that the pack brings. */
  'handover.begin': message({
    from: ['old_main'],
    body: z.strictObject({ ...handover, baseBranch: branch, base: shaSchema, bytes: count, heads: z.array(z.strictObject({ taskId: idSchema, sha: shaSchema })).max(10_000) }),
  }),
  /** rows: one `handoverRowSchema` in JSON on each line. */
  'handover.chunk': message({
    from: ['old_main'],
    isBinary: true,
    body: z.strictObject({
      ...handover,
      seq: z.number().int().positive(),
      part: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('commits') }),
        z.strictObject({ kind: z.literal('rows') }),
        z.strictObject({ kind: z.literal('picture'), pictureId: idSchema }),
        z.strictObject({ kind: z.literal('log'), gateRunId: idSchema }),
      ]),
      ...piece,
    }),
  }),
  'handover.end': message({ from: ['old_main'], body: z.strictObject({ ...handover, digest: hex32 }) }),
  'handover.prepared': message({ from: ['new_main'], body: z.strictObject({ ...handover, digest: hex32 }) }),
  /** Sent again at every connection until `handover.done`. */
  'handover.release': message({ from: ['old_main'], body: z.strictObject({ release: handoverReleaseSchema }) }),
  'handover.done': message({ from: ['new_main'], body: z.strictObject({ ...handover, epoch }) }),
} satisfies Record<string, LinkMessageDef>;

export type LinkMessageName = keyof typeof linkMessages;
export type LinkBody<N extends LinkMessageName> = z.output<(typeof linkMessages)[N]['body']>;
/** A union, so checking `t` narrows the rest. */
export type LinkMessage<N extends LinkMessageName = LinkMessageName> = { [T in N]: { t: T; v: number } & LinkBody<T> }[N];

export const linkMessageNames = Object.keys(linkMessages) as LinkMessageName[];
const defOf = (name: LinkMessageName): LinkMessageDef => linkMessages[name];

/** Whether a computer may send this to another one that sees it as `side`. */
export const maySend = (side: LinkSide, name: LinkMessageName): boolean => defOf(name).from.includes(side);

export const linkMessage = <N extends LinkMessageName>(t: N, body: LinkBody<N>): LinkMessage<N> => ({ ...body, t, v: LINK_PROTOCOL }) as LinkMessage<N>;

export type LinkRefusal = 'too_large' | 'invalid' | 'unknown' | 'version' | 'forbidden';

const head = z.looseObject({ t: z.string(), v: z.number().int().positive() });

/**
 * Reads the body of a JSON frame. `sides`: all that the sender is to this computer, by the records of this one. After it,
 * the receiver still checks `maySend` with the side that belongs to the job, project or handover that the message names.
 * `isSameVersion`: the sender's `hello` named this very version of MINION. False before that.
 */
export const readLinkMessage = (
  body: Uint8Array,
  { sides, isSameVersion }: { sides: readonly LinkSide[]; isSameVersion: boolean },
): { ok: true; message: LinkMessage } | { ok: false; code: LinkRefusal } => {
  const refuse = (code: LinkRefusal) => ({ ok: false, code }) as const;
  if (body.length > (isSameVersion ? LINK_MAX_FRAME_BYTES : LINK_MAX_GREETING_BYTES)) return refuse('too_large');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return refuse('invalid');
  }
  const start = head.safeParse(json);
  if (!start.success) return refuse('invalid');
  const { t, v, ...rest } = start.data;
  const def = Object.hasOwn(linkMessages, t) ? defOf(t as LinkMessageName) : null;
  const isReadable = def?.early === 'always' || (v === LINK_PROTOCOL && (isSameVersion || def?.early === 'pairing'));
  // Before the name: a newer version may say something that this one doesn't know.
  if (!isReadable) return refuse('version');
  if (!def) return refuse('unknown');
  if (!def.from.some(side => sides.includes(side))) return refuse('forbidden');
  if (def.maxBytes !== undefined && body.length > def.maxBytes) return refuse('too_large');
  const parsed = def.body.safeParse(rest);
  return parsed.success ? { ok: true, message: { ...parsed.data, t, v } as unknown as LinkMessage } : refuse('invalid');
};
