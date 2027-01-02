import { z } from 'zod';
import { errorKindSchema, idSchema, msSchema, shaSchema, taskStateSchema, turnOutcomeSchema, approvalStatusSchema } from './common.ts';
import { approvalViewSchema, leadPartSchema } from './approval.ts';
import { deviceViewSchema } from './access.ts';
import { turnActivitySchema } from './activity.ts';
import { quotaReadingSchema } from './quota.ts';
import { brainStatusSchema } from './brain.ts';
import { pictureViewSchema } from './pictures.ts';
import { handoverViewSchema, linkStatusSchema, machineViewSchema } from './link.ts';
import { noteSchema } from './memory.ts';
import { turnSetupSchema } from './models.ts';
import { roleSchema } from './roles.ts';
import { waitReasonSchema } from './scheduler.ts';
import { settingsSchema } from './settings.ts';
import type { TaskEventType } from './transition.ts';
import {
  accountViewSchema,
  gateRunViewSchema,
  holdViewSchema,
  messagePassedSchema,
  messageViewSchema,
  projectViewSchema,
  questionViewSchema,
  roleChatViewSchema,
  sessionViewSchema,
  taskViewSchema,
} from './views.ts';

const taskEventTypeSchema = z.enum([
  'dispatched',
  'submitted',
  'submitted_unread',
  'asked_lead',
  'turn_ended_without_result',
  'turn_limit',
  'turn_interrupted',
  'setup_failed',
  'turn_error',
  'gates_passed',
  'gates_failed',
  'changes_requested',
  'merge_approved',
  'merge_recorded',
  'merge_conflict',
  'base_moved',
  'base_blocked',
  'checks_unavailable',
  'merged',
  'reported',
  'report_accepted',
  'owner_answered',
  'lead_freed',
  'taken_back',
  'cancelled',
  'nothing_changed',
  'closed',
] as const satisfies readonly TaskEventType[]);

/**
 * One piece of a turn's text. Pieces with `final: false` append to their block. The piece
 * with `final: true` carries the whole block and replaces them. See `applyTurnText`.
 * A block that is still not final when its turn has ended was cut off.
 */
export const turnTextSchema = z.object({
  turnId: idSchema,
  block: z.string(),
  text: z.string(),
  final: z.boolean(),
});
export type TurnText = z.infer<typeof turnTextSchema>;

/** The single implementation of that rule, used by the database and the browser alike. */
export const applyTurnText = (
  current: { text: string; final: boolean } | undefined,
  piece: { text: string; final: boolean },
): { text: string; final: boolean } => {
  if (piece.final) return { text: piece.text, final: true };
  if (current?.final) return current;
  return { text: (current?.text ?? '') + piece.text, final: false };
};

/**
 * Everything the event log can contain. Payloads carry whole views, so a client replaces
 * what it has instead of working out what changed.
 *
 * These change a field of a view by themselves, and no `*.updated` event follows for it:
 * task.wait (wait, waitUntil), task.progress (progressNote), lead.wait (leadWait),
 * lead.paused and lead.resumed (leadPausedReason), role.chat (roleChats), quota.updated (readings, limitedUntil),
 * turn.started and turn.ended (SessionView.runningTurn, setup), message.delivered (deliveredTurn, isEditable),
 * approval.resolved (status, decidedAt, lead, unanswered), hold.released (the hold is gone).
 * Every other change of a view, such as `ProjectView.progress`, `AccountView.running` or
 * `TaskView.sessionId`, comes with the `*.updated` event of that view, or `task.state`.
 */
export const eventSchemas = {
  'project.created': z.object({ project: projectViewSchema }),
  'project.updated': z.object({ project: projectViewSchema }),
  'project.removed': z.object({ projectId: idSchema }),
  'roles.updated': z.object({ projectId: idSchema, roles: z.array(roleSchema), direct: roleSchema.nullable() }),
  'rules.updated': z.object({ projectId: idSchema, rules: z.string() }),
  /** Also sent for a new note. */
  'note.saved': z.object({ note: noteSchema }),
  'note.deleted': z.object({ noteId: idSchema }),
  'brain.updated': z.object({ projectId: idSchema, status: brainStatusSchema }),

  /** Also sent for a new account. */
  'account.updated': z.object({ account: accountViewSchema }),
  'account.removed': z.object({ accountId: idSchema }),
  /** Never carries the sign-in link: events are stored, and the link is a secret. */
  'account.sign_in': z.object({
    accountId: idSchema,
    phase: z.enum(['started', 'finished', 'failed', 'cancelled', 'duplicate']),
    /** Phase `duplicate`: the account that already has this login. */
    duplicateOf: idSchema.optional(),
  }),
  'quota.updated': z.object({
    accountId: idSchema,
    readings: z.array(quotaReadingSchema),
    limitedUntil: msSchema.nullable(),
  }),

  'task.created': z.object({ task: taskViewSchema }),
  'task.updated': z.object({ task: taskViewSchema }),
  'task.state': z.object({
    taskId: idSchema,
    from: taskStateSchema,
    to: taskStateSchema,
    cause: taskEventTypeSchema,
    task: taskViewSchema,
  }),
  /** Only when the reasons change. An empty list means it no longer waits. */
  'task.wait': z.object({ taskId: idSchema, reasons: z.array(waitReasonSchema), until: msSchema.nullable() }),
  'task.progress': z.object({ taskId: idSchema, text: z.string() }),
  'task.handoff': z.object({ taskId: idSchema, by: z.enum(['agent', 'system']) }),

  'session.created': z.object({ session: sessionViewSchema }),
  'session.updated': z.object({ session: sessionViewSchema }),
  'turn.started': z.object({
    turnId: idSchema,
    sessionId: idSchema,
    taskId: idSchema.nullable(),
    accountId: idSchema,
    messageIds: z.array(idSchema),
    /** As `SessionView.setup` from now on. */
    setup: turnSetupSchema.optional(),
  }),
  'turn.text': turnTextSchema,
  /** A step. With the name `SHOWN_PICTURE` it is a picture that the agent put into its message, and `summary` says what it shows. */
  'turn.tool': z.object({
    turnId: idSchema,
    callId: z.string(),
    name: z.string(),
    summary: z.string(),
    phase: z.enum(['start', 'end']),
    ok: z.boolean().optional(),
    /** The copy of the picture that the agent looked at. It can be gone by now. */
    picture: pictureViewSchema.optional(),
    /** `toolOutput` has the end of what it printed. */
    hasOutput: z.literal(true).optional(),
  }),
  /** Holds until the turn writes, uses a tool or does something else. Deleted some time after the turn. */
  'turn.activity': z.object({ turnId: idSchema, activity: turnActivitySchema }),
  'turn.ended': z.object({
    turnId: idSchema,
    sessionId: idSchema,
    outcome: turnOutcomeSchema,
    errorKind: errorKindSchema.optional(),
    /** Readable. Set unless the outcome is `ok`: the lead has no other place to show why it stopped. */
    reason: z.string().optional(),
    costUsd: z.number().optional(),
  }),

  'message.created': z.object({ message: messageViewSchema }),
  /** The owner changed one that no agent has read. */
  'message.updated': z.object({ message: messageViewSchema }),
  /** `turnId` null: returned to the inbox, because the turn that read them didn't end ok. `passed`: as in the view, for one that came during the turn. */
  'message.delivered': z.object({ messageIds: z.array(idSchema), turnId: idSchema.nullable(), passed: messagePassedSchema.optional() }),
  'question.created': z.object({ question: questionViewSchema }),
  'question.answered': z.object({ question: questionViewSchema }),
  'hold.created': z.object({ hold: holdViewSchema }),
  'hold.released': z.object({ holdId: idSchema, by: z.enum(['owner', 'system', 'expiry']) }),
  /** Also sent again when it goes on from the Manager to the owner. */
  'approval.created': z.object({ approval: approvalViewSchema }),
  /** `lead`: only when the Manager decided. `unanswered`: only when nobody did in time. */
  'approval.resolved': z.object({ approvalId: idSchema, status: approvalStatusSchema.exclude(['pending']), lead: leadPartSchema.optional(), unanswered: z.literal(true).optional() }),

  'gate.started': z.object({ run: gateRunViewSchema }),
  'gate.finished': z.object({ run: gateRunViewSchema }),
  'merge.finished': z.object({ taskId: idSchema, sha: shaSchema, baseSha: shaSchema }),
  /** A push was asked for, has ended or waits for another try. `getPush` says how things stand. */
  'push.changed': z.object({ projectId: idSchema }),
  'merge.blocked': z.object({ taskId: idSchema, files: z.array(z.string()), checkout: z.string() }),

  'lead.paused': z.object({ projectId: idSchema, reason: z.string() }),
  'lead.resumed': z.object({ projectId: idSchema }),
  'lead.wait': z.object({ projectId: idSchema, reasons: z.array(waitReasonSchema), until: msSchema.nullable() }),
  /** The conversation with another role was paused or resumed, or waits for something else. */
  'role.chat': z.object({ projectId: idSchema, chat: roleChatViewSchema }),

  'settings.updated': z.object({ settings: settingsSchema }),
  'device.paired': z.object({ device: deviceViewSchema }),
  'device.revoked': z.object({ deviceId: idSchema }),

  'link.updated': z.object({ link: linkStatusSchema }),
  /** Something about the pairing has changed. Only that: the code and the number come from the `linkPairing` route. */
  'link.pairing': z.object({}),
  'machine.paired': z.object({ machine: machineViewSchema }),
  'machine.updated': z.object({ machine: machineViewSchema }),
  'machine.unlinked': z.object({ machineId: idSchema }),
  'handover.updated': z.object({ handover: handoverViewSchema }),

  'recovery.finished': z.object({ turnsInterrupted: z.array(idSchema), processesKilled: z.number().int() }),
};

export type EventType = keyof typeof eventSchemas;
export type EventMap = { [K in EventType]: z.infer<(typeof eventSchemas)[K]> };

type Envelope<K extends EventType> = {
  seq: number;
  projectId: string | null;
  /** The transcript it belongs to. Set on every `turn.*` event. */
  sessionId: string | null;
  type: K;
  payload: EventMap[K];
  at: number;
};
/** A union, so checking `type` narrows `payload`. */
export type StoredEvent<K extends EventType = EventType> = { [T in K]: Envelope<T> }[K];

const envelopes = Object.entries(eventSchemas).map(([type, payload]) =>
  z.object({
    seq: z.number().int().positive(),
    projectId: idSchema.nullable(),
    sessionId: idSchema.nullable(),
    type: z.literal(type),
    payload,
    at: msSchema,
  }),
);
export const storedEventSchema = z.discriminatedUnion(
  'type',
  envelopes as [(typeof envelopes)[number], ...typeof envelopes],
) as unknown as z.ZodType<StoredEvent>;

// WebSocket ---------------------------------------------------------------

export const EVENTS_PATH = '/api/events';

/**
 * Query of the socket address. Authentication is the device cookie plus an allowed Origin;
 * nothing secret is ever put in the address.
 */
export const eventsQuerySchema = z.object({
  after: z.coerce.number<number>().int().nonnegative(),
  epoch: z.string().min(1),
});
export type EventsQuery = z.infer<typeof eventsQuerySchema>;

/**
 * The stream isn't filtered by project, so every `event.seq` is the previous one plus 1.
 * A client that sees a gap reconnects. On `resync` it loads its snapshots again.
 * Order: hello, then events up to `caught_up`, then live events.
 * `resync` can come at any point and is always the last frame: the daemon closes the socket,
 * and the client connects again with the `seq` and `epoch` of its new snapshots.
 */
export const serverFrameSchema = z.discriminatedUnion('t', [
  /** Another `version` than the page was built with: reload the page. */
  z.object({ t: z.literal('hello'), epoch: z.string(), latestSeq: z.number().int().nonnegative(), version: z.string() }),
  z.object({ t: z.literal('event'), event: storedEventSchema }),
  z.object({ t: z.literal('caught_up'), seq: z.number().int().nonnegative() }),
  /** Every SOCKET_PING_MS. A page that sees no frame at all for SOCKET_SILENCE_MS connects again. */
  z.object({ t: z.literal('ping') }),
  /** epoch: another database. pruned: `after` is too old, or newer than the log. */
  z.object({ t: z.literal('resync'), why: z.enum(['epoch', 'pruned', 'slow_client']) }),
]);
export type ServerFrame = z.infer<typeof serverFrameSchema>;

/**
 * Close code after a device is revoked or signed out. The client must not reconnect by itself.
 * A device that was revoked while away gets a refused connection instead, and browsers hide
 * why. So after a failed connection the client calls the `me` route: `unauthorized` means
 * pair again, no answer means offline.
 */
export const SOCKET_CLOSE_UNAUTHORIZED = 4401;
