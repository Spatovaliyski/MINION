import { LIMIT_RETRY_FIRST_MS, LIMIT_RETRY_MAX_MS, MAX_LEAD_TURNS_IN_A_ROW, MAX_ROLE_ANSWERS_IN_A_ROW, MESSAGE_BATCH_MS, REQUEST_BATCH_MS, REQUEST_KEY, type MessageRecord, type Ms } from '@orc/contracts';

/** Overloads usually pass within a minute or two, so this starts far lower than after a limit. */
export const OVERLOAD_RETRY_FIRST_MS: Ms = 30_000;
export const OVERLOAD_RETRY_MAX_MS: Ms = 15 * 60_000;

const doubling = (first: Ms, max: Ms, earlier: number): Ms => Math.min(max, first * 2 ** Math.max(0, earlier));

/**
 * When an agent's waiting messages may start a turn; null when none of them should. Uses only
 * stored times, so a restart neither loses nor restarts the wait. `notBefore` is the back-off
 * after an overload and holds back owner messages too. A worker stands still for a request.
 */
export const wakeAt = (messages: readonly (Pick<MessageRecord, 'sender' | 'wakes' | 'createdAt'> & Partial<Pick<MessageRecord, 'idempotencyKey'>>)[], notBefore: Ms | null = null): Ms | null => {
  let earliest: Ms | null = null;
  for (const message of messages) {
    if (!message.wakes) continue;
    const at = message.createdAt + (message.sender === 'owner' ? 0 : message.idempotencyKey?.startsWith(REQUEST_KEY) ? REQUEST_BATCH_MS : MESSAGE_BATCH_MS);
    if (earliest === null || at < earliest) earliest = at;
  }
  return earliest === null ? null : Math.max(earliest, notBefore ?? 0);
};

/**
 * The account fields to store after a turn ended as `limit`. A reset time that has already
 * passed is treated as unknown: believing it would retry at once, again and again.
 */
export const limitBackoff = (limit: { resetsAt: Ms | null; strikes: number; now: Ms }): { limitedUntil: Ms; limitStrikes: number } =>
  limit.resetsAt !== null && limit.resetsAt > limit.now
    ? { limitedUntil: limit.resetsAt, limitStrikes: limit.strikes }
    : {
        limitedUntil: limit.now + doubling(LIMIT_RETRY_FIRST_MS, LIMIT_RETRY_MAX_MS, limit.strikes),
        limitStrikes: limit.strikes + 1,
      };

/**
 * `notBefore` after an overload. `random` is a number from 0 to 1: it spreads agents that failed
 * together over the second half of the wait. Never earlier than the provider asked for.
 */
export const overloadBackoff = (overload: {
  /** Overloads in a row before this one. */
  earlier: number;
  retryAfterMs: Ms | null;
  random: number;
  now: Ms;
}): Ms => {
  const wait = doubling(OVERLOAD_RETRY_FIRST_MS, OVERLOAD_RETRY_MAX_MS, overload.earlier);
  const spread = Math.round(wait * (0.5 + overload.random / 2));
  return overload.now + Math.max(spread, Math.ceil(overload.retryAfterMs ?? 0));
};

/**
 * Why the lead, or the conversation with the role of this `name`, has to be paused instead of starting another turn, or null. Ask when it is about
 * to start, with `Reader.leadTurnsInARow`: a lead that ended its last turn with nothing left to
 * read is simply done.
 */
export const leadPauseReason = (turnsInARow: number, name = 'The Manager', answersInARow = 0): string | null => {
  const next = 'without any task changing state. Resume it or send it a message to continue.';
  if (turnsInARow >= MAX_LEAD_TURNS_IN_A_ROW) return `${name} ran ${turnsInARow} turns in a row ${next}`;
  return answersInARow >= MAX_ROLE_ANSWERS_IN_A_ROW ? `${name} read ${answersInARow} answers of other roles and requests of workers in a row ${next}` : null;
};
