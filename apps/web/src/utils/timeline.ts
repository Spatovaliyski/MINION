import { applyTurnText, questionIn, type Id, type MessagePassed, type MessageView, type StoredEvent, type TimelineItem, type TimelinePage } from '@orc/contracts';

export interface TimelineData {
  sessionId: Id;
  /** Oldest first. */
  items: TimelineItem[];
  /** Where the page before the first item starts. Null at the start of the transcript. */
  nextBefore: number | null;
  /** A message belongs here that no event or snapshot has shown us: load the newest page again. */
  incomplete: boolean;
}

/**
 * Identifies a row across pages, events and renders. A message that replaces a text block
 * keeps the block's key, so the row on screen changes its content instead of being rebuilt.
 */
export const timelineKey = (item: TimelineItem): string => {
  switch (item.kind) {
    case 'message':
      return item.message.source ? `text:${item.message.source.turnId}:${item.message.source.block}` : `message:${item.message.id}`;
    case 'text':
      return `text:${item.turnId}:${item.block}`;
    case 'tool':
      return `tool:${item.turnId}:${item.callId}`;
    case 'turn':
      return `turn:${item.turnId}`;
    case 'approval':
      return `approval:${item.approval.id}`;
    case 'question':
      return `question:${item.question.id}`;
  }
};

const replaceAt = (items: TimelineItem[], index: number, item: TimelineItem) => {
  const next = items.slice();
  next[index] = item;
  return next;
};

// Searched from the end, because what still changes is almost always recent.
const indexOfKey = (items: TimelineItem[], key: string) => items.findLastIndex(item => timelineKey(item) === key);

/** Changes every item the callback answers for; keeps the list when it answers for none. */
const patchItems = (data: TimelineData, change: (item: TimelineItem) => TimelineItem | null): TimelineData => {
  let changed = false;
  const items = data.items.map(item => {
    const next = change(item);
    if (!next) return item;
    changed = true;
    return next;
  });
  return changed ? { ...data, items } : data;
};

/** What the turn did last counts, so what it said about itself before that is over. */
const withoutActivity = (data: TimelineData, turnId: Id): TimelineData =>
  patchItems(data, item => {
    if (item.kind !== 'turn' || item.turnId !== turnId || !item.activity) return null;
    const { activity: _, ...turn } = item;
    return turn;
  });

/**
 * Marks messages as given to a turn of this session and adds the ones that were sent before
 * the session existed. They go where they were written, as the daemon places them.
 */
const deliver = (data: TimelineData, messageIds: readonly Id[], turnId: Id, passed: MessagePassed | null, known: readonly MessageView[]): TimelineData => {
  const given = { deliveredTurn: turnId, passed, isEditable: false };
  let next = patchItems(data, item => (item.kind === 'message' && messageIds.includes(item.message.id) ? { ...item, message: { ...item.message, ...given } } : null));

  for (const id of messageIds) {
    if (next.items.some(item => item.kind === 'message' && item.message.id === id)) continue;
    const message = known.find(candidate => candidate.id === id);
    if (!message) {
      next = { ...next, incomplete: true };
      continue;
    }
    const later = next.items.findIndex(item => item.at > message.createdAt);
    // Older than everything loaded: it arrives with its own page.
    if (later === 0 && next.nextBefore !== null) continue;
    const at = later === -1 ? next.items.length : later;
    // The true number isn't known here. A neighbour's keeps the row on the right page.
    const seq = (next.items[at] ?? next.items[at - 1])?.seq ?? 1;
    const item: TimelineItem = { kind: 'message', seq, at: message.createdAt, message: { ...message, ...given } };
    next = { ...next, items: [...next.items.slice(0, at), item, ...next.items.slice(at)] };
  }
  return next;
};

/**
 * The next state of one transcript. Follows the rules the daemon builds its pages with: the
 * first event of a row fixes its place, later ones only change what it shows.
 * `known` are the project's messages that wait in, or just left, an agent's inbox.
 */
export const reduceTimeline = (data: TimelineData, event: StoredEvent, known: readonly MessageView[] = []): TimelineData => {
  const isOurs = event.sessionId === data.sessionId;
  const append = (item: TimelineItem): TimelineData =>
    indexOfKey(data.items, timelineKey(item)) === -1 ? { ...data, items: [...data.items, item] } : data;
  const row = { seq: event.seq, at: event.at };

  switch (event.type) {
    case 'message.created': {
      const { message } = event.payload;
      if (message.sessionId !== data.sessionId) return data;
      const item: TimelineItem = { ...row, kind: 'message', message };
      const key = timelineKey(item);
      const old = data.items[indexOfKey(data.items, key)];
      if (old?.kind === 'message') return data;
      return { ...data, items: [...data.items.filter(other => other !== old), item] };
    }
    case 'message.updated': {
      const { message } = event.payload;
      return patchItems(data, item => (item.kind === 'message' && item.message.id === message.id ? { ...item, message } : null));
    }
    case 'message.delivered': {
      const { messageIds, turnId, passed = null } = event.payload;
      if (turnId !== null && isOurs) return deliver(data, messageIds, turnId, passed, known);
      return patchItems(data, item =>
        item.kind === 'message' && messageIds.includes(item.message.id) ? { ...item, message: { ...item.message, deliveredTurn: turnId, passed, isEditable: false } } : null,
      );
    }
    case 'turn.started': {
      const { turnId, messageIds } = event.payload;
      if (!isOurs) return data;
      return deliver(append({ ...row, kind: 'turn', turnId, state: 'running', errorKind: null, reason: null, endedAt: null }), messageIds, turnId, null, known);
    }
    case 'turn.text': {
      if (!isOurs) return data;
      const { turnId, block, ...piece } = event.payload;
      const index = indexOfKey(data.items, `text:${turnId}:${block}`);
      const old = data.items[index];
      if (!old) return withoutActivity(append({ ...row, kind: 'text', turnId, block, ...applyTurnText(undefined, piece) }), turnId);
      // A message already stands in place of this block.
      if (old.kind !== 'text') return data;
      return withoutActivity({ ...data, items: replaceAt(data.items, index, { ...old, ...applyTurnText(old, piece) }) }, turnId);
    }
    case 'turn.tool': {
      if (!isOurs) return data;
      const { turnId, callId, name, summary, phase, ok, picture, hasOutput } = event.payload;
      const status = phase === 'start' ? 'running' : ok === undefined ? 'unknown' : ok ? 'ok' : 'failed';
      const index = indexOfKey(data.items, `tool:${turnId}:${callId}`);
      const old = data.items[index];
      const more = { ...(picture && { picture }), ...(hasOutput && { hasOutput }), ...(phase === 'end' && { endedAt: event.at }) };
      if (old?.kind !== 'tool') return withoutActivity(append({ ...row, kind: 'tool', turnId, callId, name, summary, status, ...more }), turnId);
      return withoutActivity({ ...data, items: replaceAt(data.items, index, { ...old, status, summary: summary || old.summary, ...more }) }, turnId);
    }
    case 'turn.activity': {
      const { turnId, activity } = event.payload;
      return patchItems(data, item => (item.kind === 'turn' && item.turnId === turnId ? { ...item, activity: { at: event.at, what: activity } } : null));
    }
    case 'turn.ended': {
      if (!isOurs) return data;
      const { turnId, outcome, errorKind = null, reason = null } = event.payload;
      return patchItems(data, item => {
        if (item.kind === 'turn' && item.turnId === turnId) return { ...item, state: outcome, errorKind, reason, endedAt: event.at };
        // Nobody will report the end of this call any more.
        if (item.kind === 'tool' && item.turnId === turnId && item.status === 'running') return { ...item, status: 'unknown' };
        return null;
      });
    }
    case 'approval.created': {
      const { approval } = event.payload;
      if (!isOurs) return data;
      // It comes again when it goes on to the owner.
      return patchItems(append({ ...row, kind: 'approval', approval }), item => (item.kind === 'approval' && item.approval.id === approval.id ? { ...item, approval } : null));
    }
    case 'approval.resolved': {
      const { approvalId, status, lead, unanswered } = event.payload;
      return patchItems(data, item =>
        item.kind === 'approval' && item.approval.id === approvalId ? { ...item, approval: { ...item.approval, status, decidedAt: event.at, ...(lead && { lead }), ...(unanswered && { unanswered }) } } : null,
      );
    }
    case 'question.created': {
      const { question } = event.payload;
      if (!isOurs) return data;
      // It comes again when it goes on to the owner.
      return patchItems(append({ ...row, kind: 'question', question }), item => (item.kind === 'question' && item.question.id === question.id ? { ...item, question } : null));
    }
    case 'question.answered': {
      const { question } = event.payload;
      return patchItems(data, item =>
        item.kind === 'question' && item.question.id === question.id ? { ...item, question }
        : item.kind === 'message' && questionIn(item.message) === question.id ? { ...item, question }
        : null,
      );
    }
    default:
      return data;
  }
};

/** The newest page, keeping the older rows that are already loaded. */
export const mergeNewestPage = (sessionId: Id, old: TimelineData | null, page: TimelinePage): TimelineData => {
  const first = page.items[0]?.seq ?? 0;
  const keys = new Set(page.items.map(timelineKey));
  const older = old?.items.filter(item => item.seq < first && !keys.has(timelineKey(item))) ?? [];
  return {
    sessionId,
    items: [...older, ...page.items],
    nextBefore: old && older.length > 0 ? old.nextBefore : page.nextBefore,
    incomplete: false,
  };
};

/** Puts the page before the first item in front of it. */
export const prependPage = (data: TimelineData, page: TimelinePage): TimelineData => {
  const keys = new Set(data.items.map(timelineKey));
  return { ...data, items: [...page.items.filter(item => !keys.has(timelineKey(item))), ...data.items], nextBefore: page.nextBefore };
};
