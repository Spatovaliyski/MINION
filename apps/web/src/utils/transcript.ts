import { isWithLead, questionIn, SHOWN_PICTURE, type AgentAddress, type ApprovalView, type Id, type MessageBadge, type MessageView, type Ms, type PictureView, type QuestionView, type TimelineItem, type TurnActivity } from '@orc/contracts';
import { timelineKey } from './timeline';

export type ToolStep = Extract<TimelineItem, { kind: 'tool' }>;
export type EndedTurn = Extract<TimelineItem, { kind: 'turn' }>;

/** `turnId`: of this session, whose work the row is. What others wrote belongs to none. */
export type TranscriptRow = { key: string; at: Ms; turnId: Id | null } & (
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
  /** What the Manager tells a worker, or a worker asks it. `question`: null while it has no answer, left out when nothing was asked. */
  | { kind: 'talk'; from: AgentAddress; to: AgentAddress; taskId: Id | null; text: string; question?: QuestionView | null }
  /** One that the agent put into what it wrote above. */
  | { kind: 'picture'; what: string; picture: PictureView }
  | { kind: 'notice'; text: string; badge: MessageBadge; taskId: Id | null }
  /** `isWhole`: part of a turn that the reader has opened. Nothing of it is folded again. */
  | { kind: 'steps'; steps: ToolStep[]; isWhole?: true }
  /** Heads the work of a turn that is over. `ms`: null while its beginning isn't loaded. `inSight`: the last of those that failed, while the rest is folded. */
  | { kind: 'worked'; ms: Ms | null; steps: number; failed: number; inSight: ToolStep[] }
  | { kind: 'ended'; turn: EndedTurn }
  | { kind: 'approval'; approval: ApprovalView }
  | { kind: 'question'; question: QuestionView }
);

/** The Manager answers a question by its id, which stands at its end. Nobody else needs it. */
const QUESTION_ID = /\n\nQuestion id: [\w-]+$/;
/** How many failed steps of a folded turn stay in sight, the last ones. The head counts all. */
const FAILED_SHOWN = 3;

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

const rowOf = (item: TimelineItem, sessionId: Id, runningTurnId: Id | null): TranscriptRow | null => {
  const base = { key: timelineKey(item), at: item.at, turnId: turnOf(item) };
  switch (item.kind) {
    case 'message': {
      const { message } = item;
      const { sender, recipient, taskId, body } = message;
      const isOwn = message.sessionId === sessionId;
      if (sender === 'owner') return { ...base, kind: 'owner', message };
      if (sender === 'system') return { ...base, kind: 'notice', text: body, badge: message.badge, taskId };
      const text = body.replace(QUESTION_ID, '');
      // In the chat of the worker that gets it, its text stands in full: that is what it works from.
      if (isOwn && sender === 'lead' && recipient !== 'owner') return { ...base, kind: 'talk', from: sender, to: recipient, taskId, text };
      if (questionIn(message) !== null && recipient !== 'owner') {
        // Whoever asked has the question itself in its chat.
        return isOwn ? null : { ...base, turnId: null, kind: 'talk', from: sender, to: recipient, taskId, text, question: item.question ?? null };
      }
      return {
        ...base,
        // Its turn is one of another session.
        turnId: isOwn ? base.turnId : null,
        kind: 'agent',
        text,
        badge: message.badge,
        from: isOwn ? null : sender,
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
      if (item.name === SHOWN_PICTURE) return item.picture ? { ...base, kind: 'picture', what: item.summary, picture: item.picture } : null;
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

/**
 * Turns the timeline of one session into the rows to show, oldest first. The timeline has a
 * turn where it started; how it ended is told after the last thing it did. `liveCallId`: the
 * step that the live row shows, so that it isn't there twice.
 */
export const toRows = (items: readonly TimelineItem[], sessionId: Id, runningTurnId: Id | null, liveCallId: string | null = null): TranscriptRow[] => {
  const rows: TranscriptRow[] = [];
  const add = (row: TranscriptRow) => {
    const last = rows.at(-1);
    if (row.kind === 'steps' && last?.kind === 'steps' && last.turnId === row.turnId) last.steps.push(...row.steps);
    else rows.push(row);
  };

  const lastOfTurn = new Map(items.map(item => [turnOf(item), item]));
  const endings = new Map<Id, TranscriptRow>();
  for (const item of items) {
    const isLive = item.kind === 'tool' && item.turnId === runningTurnId && item.callId === liveCallId;
    const row = isLive ? null : rowOf(item, sessionId, runningTurnId);
    if (row?.kind === 'ended') endings.set(row.turn.turnId, row);
    else if (row) add(row);

    const turnId = turnOf(item);
    const ending = turnId !== null && lastOfTurn.get(turnId) === item ? endings.get(turnId) : undefined;
    if (ending) add(ending);
  }
  return rows;
};

const stepsOf = (rows: readonly TranscriptRow[]): ToolStep[] => rows.flatMap(row => (row.kind === 'steps' ? row.steps : []));
const workedKey = (turnId: Id): string => `worked:${turnId}`;

/**
 * Puts the work of each turn that is over behind one line that says how long it took. What the turn
 * said last stays, and so does all that failed, was declined or is asked. `open`: the keys of the
 * lines that the reader has opened.
 */
export const foldTurns = (rows: readonly TranscriptRow[], items: readonly TimelineItem[], runningTurnId: Id | null, open: ReadonlySet<string>): TranscriptRow[] => {
  const turns = new Map(items.flatMap(item => (item.kind === 'turn' ? [[item.turnId, item] as const] : [])));
  const lastSaid = new Map(rows.flatMap(row => (row.kind === 'agent' && row.turnId !== null ? [[row.turnId, row.key] as const] : [])));
  const isWork = (row: TranscriptRow): boolean =>
    row.kind === 'steps' || (row.kind === 'agent' && lastSaid.get(row.turnId!) !== row.key) || (row.kind === 'approval' && row.approval.status === 'allowed');

  // What nobody has reported the end of, such as while the PC is away, is no work that is over.
  const isOpenEnded = new Set(items.flatMap(item => (item.kind === 'tool' && item.status === 'running' ? [item.turnId] : [])));
  const work = new Map<Id, TranscriptRow[]>();
  for (const row of rows) {
    if (row.turnId === null || row.turnId === runningTurnId || turns.get(row.turnId)?.state === 'running' || isOpenEnded.has(row.turnId) || !isWork(row)) continue;
    work.set(row.turnId, [...(work.get(row.turnId) ?? []), row]);
  }

  return rows.flatMap((row): TranscriptRow[] => {
    const all = row.turnId === null ? undefined : work.get(row.turnId);
    if (!all?.includes(row)) return [row];
    const steps = stepsOf(all);
    // Words alone are no work to hide.
    if (steps.length === 0) return [row];
    const turnId = row.turnId!;
    const key = workedKey(turnId);
    const failed = steps.filter(({ status }) => status === 'failed');
    const turn = turns.get(turnId);
    const isOpen = open.has(key);
    const ms = turn?.endedAt ? turn.endedAt - turn.at : null;
    const head: TranscriptRow[] = all[0] === row ? [{ key, at: row.at, turnId, kind: 'worked', ms, steps: steps.length, failed: failed.length, inSight: isOpen ? [] : failed.slice(-FAILED_SHOWN) }] : [];
    if (!isOpen) return head;
    return [...head, row.kind === 'steps' ? { ...row, isWhole: true } : row];
  });
};

/** The keys of what an agent says further on in the same turn, with nobody else in between: its name stands above already. */
export const continuedKeys = (rows: readonly TranscriptRow[]): ReadonlySet<string> => {
  const keys = new Set<string>();
  let speaks: Id | null = null;
  for (const row of rows) {
    if (row.kind === 'agent') {
      if (row.turnId !== null && row.turnId === speaks && row.badge === null) keys.add(row.key);
      speaks = row.turnId;
    } else if (row.turnId === null) speaks = null;
  }
  return keys;
};

/** `since`: when that began, as far as anybody said so. */
export type CurrentStep = { since: Ms | null } & ({ kind: 'tool'; step: ToolStep } | { kind: 'approval' | 'manager' | 'writing' } | TurnActivityStep);
type TurnActivityStep = Exclude<TurnActivity, { kind: 'writing' }> | { kind: 'file'; file: string | null };

const activityStep = (what: TurnActivity): TurnActivityStep => (what.kind === 'writing' ? { kind: 'file', file: what.file } : what);

/** What a running turn is doing, from the last thing it reported. Never a guess at progress. */
export const currentStep = (items: readonly TimelineItem[], turnId: Id): CurrentStep => {
  // Whatever else it reported, the turn stands still until somebody has decided.
  const open = items.flatMap(item => (item.kind === 'approval' && item.approval.turnId === turnId && item.approval.status === 'pending' ? [item.approval] : []));
  if (open.length > 0) return { kind: open.every(isWithLead) ? 'manager' : 'approval', since: open[0]!.createdAt };
  const last = items.findLast(item => (item.kind === 'tool' || item.kind === 'text') && item.turnId === turnId);
  if (last?.kind === 'tool' && last.status === 'running') return { kind: 'tool', step: last, since: last.at };
  const activity = items.findLast(item => item.kind === 'turn' && item.turnId === turnId);
  const said = activity?.kind === 'turn' ? activity.activity : undefined;
  if (said && said.at >= (last?.kind === 'tool' ? (last.endedAt ?? last.at) : (last?.at ?? 0))) return { ...activityStep(said.what), since: said.at };
  if (last?.kind === 'text' && !last.final) return { kind: 'writing', since: null };
  return { kind: 'thinking', since: last?.kind === 'tool' ? (last.endedAt ?? null) : null };
};
