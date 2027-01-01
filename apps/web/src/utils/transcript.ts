import { isWithLead, type AgentAddress, type ApprovalView, type Id, type MessageBadge, type MessageView, type Ms, type QuestionView, type TimelineItem } from '@orc/contracts';
import { timelineKey } from './timeline';

export type ToolStep = Extract<TimelineItem, { kind: 'tool' }>;
export type EndedTurn = Extract<TimelineItem, { kind: 'turn' }>;

/** What the transcript shows. Several tool calls in a row become one row. */
export type TranscriptRow = { key: string; at: Ms } & (
  | { kind: 'owner'; message: MessageView }
  | {
      kind: 'agent';
      text: string;
      badge: MessageBadge;
      /** Who wrote it, when that isn't this session's own agent. */
      from: AgentAddress | null;
      /** The session of `from`, which tells on whose account it runs. */
      fromSessionId: Id | null;
      /** `cut`: the turn ended in the middle of this text. */
      state: 'done' | 'streaming' | 'cut';
    }
  | { kind: 'notice'; text: string; badge: MessageBadge; taskId: Id | null }
  | { kind: 'steps'; steps: ToolStep[] }
  | { kind: 'ended'; turn: EndedTurn }
  | { kind: 'approval'; approval: ApprovalView }
  | { kind: 'question'; question: QuestionView }
);

/** The Manager answers a question by its id, which stands at its end. Nobody else needs it. */
const QUESTION_ID = /\n\nQuestion id: [\w-]+$/;

const rowOf = (item: TimelineItem, sessionId: Id, runningTurnId: Id | null): TranscriptRow | null => {
  const base = { key: timelineKey(item), at: item.at };
  switch (item.kind) {
    case 'message': {
      const { message } = item;
      const isOwn = message.sessionId === sessionId;
      if (message.sender === 'owner') return { ...base, kind: 'owner', message };
      if (message.sender === 'system') return { ...base, kind: 'notice', text: message.body, badge: message.badge, taskId: message.taskId };
      return {
        ...base,
        kind: 'agent',
        text: message.body.replace(QUESTION_ID, ''),
        badge: message.badge,
        from: isOwn ? null : message.sender,
        fromSessionId: isOwn ? null : message.sessionId,
        state: 'done',
      };
    }
    case 'text':
      if (item.text.trim() === '') return null;
      return {
        ...base,
        kind: 'agent',
        text: item.text,
        badge: null,
        from: null,
        fromSessionId: null,
        state: item.final ? 'done' : item.turnId === runningTurnId ? 'streaming' : 'cut',
      };
    case 'tool':
      return { ...base, kind: 'steps', steps: [item] };
    case 'turn':
      // A turn that runs has the live row, and one that ended well has its answer.
      return item.state === 'running' || item.state === 'ok' ? null : { ...base, kind: 'ended', turn: item };
    case 'approval':
      return { ...base, kind: 'approval', approval: item.approval };
    case 'question':
      return { ...base, kind: 'question', question: item.question };
  }
};

const turnOf = (item: TimelineItem): Id | null => {
  switch (item.kind) {
    case 'message':
      return item.message.source?.turnId ?? null;
    case 'approval':
      return item.approval.turnId;
    case 'question':
      return null;
    default:
      return item.turnId;
  }
};

/**
 * Turns the timeline of one session into the rows to show, oldest first. The timeline has a
 * turn where it started; how it ended is told after the last thing it did.
 */
export const toRows = (items: readonly TimelineItem[], sessionId: Id, runningTurnId: Id | null): TranscriptRow[] => {
  const rows: TranscriptRow[] = [];
  const add = (row: TranscriptRow) => {
    const last = rows.at(-1);
    if (row.kind === 'steps' && last?.kind === 'steps') last.steps.push(...row.steps);
    else rows.push(row);
  };

  const lastOfTurn = new Map(items.map(item => [turnOf(item), item]));
  const endings = new Map<Id, TranscriptRow>();
  for (const item of items) {
    const row = rowOf(item, sessionId, runningTurnId);
    if (row?.kind === 'ended') endings.set(row.turn.turnId, row);
    else if (row) add(row);

    const turnId = turnOf(item);
    const ending = turnId !== null && lastOfTurn.get(turnId) === item ? endings.get(turnId) : undefined;
    if (ending) add(ending);
  }
  return rows;
};

export type CurrentStep = { kind: 'tool'; name: string; summary: string } | { kind: 'approval' | 'manager' } | { kind: 'writing' } | { kind: 'thinking' };

/** What a running turn is doing, from the last thing it reported. Never a guess at progress. */
export const currentStep = (items: readonly TimelineItem[], turnId: Id): CurrentStep => {
  // Whatever else it reported, the turn stands still until somebody has decided.
  const open = items.flatMap(item => (item.kind === 'approval' && item.approval.turnId === turnId && item.approval.status === 'pending' ? [item.approval] : []));
  if (open.length > 0) return { kind: open.every(isWithLead) ? 'manager' : 'approval' };
  const last = items.findLast(item => (item.kind === 'tool' || item.kind === 'text') && item.turnId === turnId);
  if (last?.kind === 'text' && !last.final) return { kind: 'writing' };
  if (last?.kind === 'tool' && last.status === 'running') return { kind: 'tool', name: last.name, summary: last.summary };
  return { kind: 'thinking' };
};
