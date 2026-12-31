import { QUOTA_WIND_DOWN_PCT, quotaLevel, readingApplies, windowCovers, type Id, type Ms, type Reader } from '@orc/contracts';

export interface WindDown {
  began(read: Reader, turn: { turnId: Id; accountId: Id; model: string | null }, now: Ms): void;
  /**
   * What the agent should be told with its next tool answer, once in a turn. Only when the account
   * passed the mark during this very turn: one that starts above it was sent there on purpose.
   */
  notice(read: Reader, turnId: Id, now: Ms): string | null;
  /** Forgets the turn. */
  ended(turnId: Id): void;
}

export const createWindDown = (): WindDown => {
  const turns = new Map<Id, { accountId: Id; model: string | null }>();

  const isLow = (read: Reader, accountId: Id, model: string | null, now: Ms): boolean =>
    read.quotaReadings(accountId).some(reading => {
      const level = windowCovers(reading, model) && readingApplies(reading, now) ? quotaLevel(reading.usedPct) : 'unknown';
      return level === 'wind_down' || level === 'stop';
    });

  return {
    began: (read, { turnId, accountId, model }, now) => {
      if (!isLow(read, accountId, model, now)) turns.set(turnId, { accountId, model });
    },
    notice: (read, turnId, now) => {
      const turn = turns.get(turnId);
      if (!turn || !isLow(read, turn.accountId, turn.model, now)) return null;
      turns.delete(turnId);
      return `This account has used more than ${QUOTA_WIND_DOWN_PCT} % of its limit. Save what is done and left with save_handoff now, then go on with your work. If the limit ends your turn, another session goes on from there.`;
    },
    ended: turnId => void turns.delete(turnId),
  };
};
