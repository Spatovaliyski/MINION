import type { Recovery } from '@orc/core';
import { addressOf, type Id, type Reader, type SessionRecord, type TimelineItem } from '@orc/contracts';

const PAGE = 200;

/** A transcript from its newest row back, read only as far as the caller goes. */
export function* newestFirst(read: Reader, sessionId: Id): Generator<TimelineItem> {
  let before: number | null | undefined;
  while (before !== null) {
    const page = read.timeline(sessionId, { limit: PAGE, ...(before !== undefined && { before }) });
    yield* page.items.toReversed();
    before = page.nextBefore;
  }
}

/** Turns in a row, counted back from the last one, for which `is` holds. */
export const turnsInARow = (read: Reader, sessionId: Id, is: (turn: Extract<TimelineItem, { kind: 'turn' }>) => boolean): number => {
  let count = 0;
  for (const item of newestFirst(read, sessionId)) {
    if (item.kind !== 'turn') continue;
    if (!is(item)) break;
    count++;
  }
  return count;
};

/** Titles of the permission requests of one turn that nobody answered in time. */
const expiredApprovals = (read: Reader, sessionId: Id, turnId: Id): string[] => {
  const titles: string[] = [];
  for (const item of newestFirst(read, sessionId)) {
    if (item.kind === 'approval' && item.approval.turnId === turnId && item.approval.status === 'expired') titles.push(item.approval.title);
    if (item.kind === 'turn' && item.turnId === turnId) break;
  }
  return titles.reverse();
};

/** How the last turn of a session ended, unless it ended ok or there was none. */
export const recoveryOf = (read: Reader, sessionId: Id): Recovery | null => {
  const turn = read.lastTurn(sessionId);
  if (!turn || turn.state === 'ok' || turn.state === 'running') return null;
  return { outcome: turn.state, reason: turn.reason, expiredApprovals: expiredApprovals(read, sessionId, turn.id) };
};

/** The last thing an agent said in a session. */
export const lastText = (read: Reader, sessionId: Id): string | null => {
  for (const item of newestFirst(read, sessionId)) if (item.kind === 'text' && item.text.trim() !== '') return item.text;
  return null;
};

/** A new session doesn't get the earlier pictures, so it is told that there were some. */
const said = ({ body, pictures }: { body: string; pictures?: readonly unknown[] | undefined }): string =>
  pictures?.length ? [body, '(sent with pictures that you do not have)'].filter(Boolean).join(' ') : body;

/** What a new session has to know about an earlier conversation. */
export const lastWords = (read: Reader, session: SessionRecord, ownerMessages: number): { owner: string[]; agent: string | null } => {
  const owner: string[] = [];
  let agent: string | null = null;
  for (const item of newestFirst(read, session.id)) {
    if (item.kind !== 'message') continue;
    if (item.message.sender === addressOf(session) && item.message.recipient === 'owner') agent ??= item.message.body;
    // One that can still be edited is left out: the next session gets it as a message, and here it would be the old text.
    if (item.message.sender === 'owner' && !item.message.isEditable) owner.push(said(item.message));
    if (owner.length >= ownerMessages) break;
  }
  return { owner: owner.reverse(), agent };
};
