import {
  applyTurnText,
  questionIn,
  type ApprovalRecord,
  type EventMap,
  type EventType,
  type Id,
  type MessageRecord,
  type QuestionView,
  type TimelineItem,
  type TimelinePage,
  type TurnRecord,
} from '@orc/contracts';
import { jsonList, type Sql } from './sql.ts';
import { messageViewOf } from './tables.ts';

/**
 * The transcript row an event belongs to. The first event with a key gives the row its place,
 * later ones only change what it shows. Turn ids contain no colon, so keys can't clash.
 */
export const rowKeyOf = <K extends EventType>(type: K, payload: EventMap[K]): string | null => {
  switch (type) {
    case 'message.created':
      return `message:${(payload as EventMap['message.created']).message.id}`;
    case 'question.created':
      return `question:${(payload as EventMap['question.created']).question.id}`;
    case 'approval.created':
      return `approval:${(payload as EventMap['approval.created']).approval.id}`;
    case 'turn.started':
      return `turn:${(payload as EventMap['turn.started']).turnId}`;
    case 'turn.text': {
      const { turnId, block } = payload as EventMap['turn.text'];
      return `text:${turnId}:${block}`;
    }
    case 'turn.tool': {
      const { turnId, callId } = payload as EventMap['turn.tool'];
      return `tool:${turnId}:${callId}`;
    }
    // Not a row of its own: it tells what the row of its turn shows.
    case 'turn.activity':
      return `activity:${(payload as EventMap['turn.activity']).turnId}`;
    default:
      return null;
  }
};

/** The current state of the rows that events only point to. */
export interface TimelineSources {
  messages(ids: Id[]): MessageRecord[];
  turns(ids: Id[]): TurnRecord[];
  questions(ids: Id[]): QuestionView[];
  approvals(ids: Id[]): ApprovalRecord[];
  latestSeq(): number;
}

interface Start {
  seq: number;
  at: number;
  type: EventType;
  rowKey: string;
  payload: string;
}

const START = 'e.seq, e.created_at AS at, e.type, e.row_key AS rowKey, e.payload';

/** A block whose text was also sent as a message is left out: the message stands in its place. */
const OWN_ROWS = `
  SELECT ${START} FROM events e
  WHERE e.session_id = @sessionId AND e.starts_row = 1 AND e.seq < @before AND e.type NOT IN ('message.created', 'turn.activity')
    AND NOT (e.type = 'turn.text' AND EXISTS (
      SELECT 1 FROM messages m
      WHERE m.source_turn = e.payload ->> '$.turnId' AND m.source_block = e.payload ->> '$.block' AND m.session_id = @sessionId))
  ORDER BY e.seq DESC LIMIT @count`;

/** Goes by the message, not by its event: which session read it is only known later. */
const MESSAGE_ROWS = `
  WITH mine(id) AS (
    SELECT id FROM messages WHERE session_id = @sessionId
    UNION
    SELECT m.id FROM turns t JOIN messages m ON m.delivered_turn = t.id WHERE t.session_id = @sessionId)
  SELECT ${START} FROM mine JOIN events e ON e.row_key = 'message:' || mine.id AND e.starts_row = 1
  WHERE e.seq < @before
  ORDER BY e.seq DESC LIMIT @count`;

const PIECES = `
  SELECT row_key AS rowKey, payload, created_at AS at FROM events
  WHERE row_key IN (SELECT value FROM json_each(@keys)) ORDER BY row_key, seq`;

const byId = <T extends { id: Id }>(rows: T[]): Map<Id, T> => new Map(rows.map(row => [row.id, row]));

/** Runs inside one read transaction. */
export const readTimeline = (
  sql: Sql,
  sources: TimelineSources,
  sessionId: Id,
  { before = Number.MAX_SAFE_INTEGER, limit }: { before?: number; limit: number },
): TimelinePage => {
  // One more than asked for tells whether an earlier page exists.
  const params = { sessionId, before, count: limit + 1 };
  const starts = [...sql.all<Start>(OWN_ROWS, params), ...sql.all<Start>(MESSAGE_ROWS, params)].sort((a, b) => b.seq - a.seq);
  const page = starts.slice(0, limit).reverse();

  const payloads = page.map(start => JSON.parse(start.payload) as unknown);
  const payloadsOf = <K extends EventType>(type: K): EventMap[K][] =>
    payloads.filter((_, index) => page[index]?.type === type) as EventMap[K][];

  const messages = byId(sources.messages(payloadsOf('message.created').map(p => p.message.id)));
  const askedOf = new Map([...messages.values()].flatMap(message => [questionIn(message)].filter(id => id !== null).map(id => [message.id, id] as const)));
  const questions = byId(sources.questions([...payloadsOf('question.created').map(p => p.question.id), ...askedOf.values()]));
  const approvals = byId(sources.approvals(payloadsOf('approval.created').map(p => p.approval.id)));
  const turns = byId(sources.turns([...payloadsOf('turn.started'), ...payloadsOf('turn.tool')].map(p => p.turnId)));

  const pieces = new Map<string, unknown[]>();
  /** When the last piece of a row came. */
  const lastAt = new Map<string, number>();
  const growing = [
    ...page.filter(start => start.type === 'turn.text' || start.type === 'turn.tool').map(start => start.rowKey),
    ...[...turns.values()].filter(({ state }) => state === 'running').map(({ id }) => `activity:${id}`),
  ];
  for (const { rowKey, payload, at } of sql.all<{ rowKey: string; payload: string; at: number }>(PIECES, { keys: jsonList(growing) })) {
    lastAt.set(rowKey, at);
    const known = pieces.get(rowKey);
    if (known) known.push(JSON.parse(payload));
    else pieces.set(rowKey, [JSON.parse(payload)]);
  }

  const itemOf = ({ seq, at, type, rowKey }: Start, payload: unknown): TimelineItem | null => {
    switch (type) {
      case 'message.created': {
        const message = messages.get((payload as EventMap['message.created']).message.id);
        if (!message) return null;
        const question = questions.get(askedOf.get(message.id) ?? '');
        // An agent can end its own text with any id.
        const isAnswered = question && question.answer !== null && question.askedBy === message.sender && question.projectId === message.projectId;
        return { seq, at, kind: 'message', message: messageViewOf(message), ...(isAnswered && { question }) };
      }
      case 'question.created': {
        const question = questions.get((payload as EventMap['question.created']).question.id);
        return question ? { seq, at, kind: 'question', question } : null;
      }
      case 'approval.created': {
        const approval = approvals.get((payload as EventMap['approval.created']).approval.id);
        return approval ? { seq, at, kind: 'approval', approval } : null;
      }
      case 'turn.started': {
        const turn = turns.get((payload as EventMap['turn.started']).turnId);
        if (!turn) return null;
        const { id, state, errorKind, reason, endedAt } = turn;
        const activity = pieces.get(`activity:${id}`)?.at(-1) as EventMap['turn.activity'] | undefined;
        return { seq, at, kind: 'turn', turnId: id, state, errorKind, reason, endedAt, ...(activity && { activity: { at: lastAt.get(`activity:${id}`)!, what: activity.activity } }) };
      }
      case 'turn.text': {
        const { turnId, block } = payload as EventMap['turn.text'];
        const joined = (pieces.get(rowKey) as EventMap['turn.text'][]).reduce(applyTurnText, { text: '', final: false });
        return { seq, at, kind: 'text', turnId, block, ...joined };
      }
      case 'turn.tool': {
        const { turnId, callId, name } = payload as EventMap['turn.tool'];
        const calls = pieces.get(rowKey) as EventMap['turn.tool'][];
        const end = calls.findLast(call => call.phase === 'end');
        const status = end
          ? end.ok === undefined ? 'unknown' : end.ok ? 'ok' : 'failed'
          : // The turn is over and nobody will report the end of this call any more.
            turns.get(turnId)?.state === 'running' ? 'running' : 'unknown';
        const summary = calls.findLast(call => call.summary !== '')?.summary ?? '';
        return { seq, at, kind: 'tool', turnId, callId, name, summary, status, ...(end?.picture && { picture: end.picture }), ...(calls.some(call => call.hasOutput) && { hasOutput: true as const }), ...(end && { endedAt: lastAt.get(rowKey)! }) };
      }
      default:
        return null;
    }
  };

  return {
    items: page.map((start, index) => itemOf(start, payloads[index])).filter(item => item !== null),
    nextBefore: starts.length > limit ? (page[0]?.seq ?? null) : null,
    seq: sources.latestSeq(),
  };
};
