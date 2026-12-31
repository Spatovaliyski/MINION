import type { Ms, WaitReason } from '@orc/contracts';
import { formatDaemonTime, formatDateTime, formatTime } from './dateFormat';

const DAY_MS = 24 * 60 * 60 * 1000;

/** "1:22AM" within a day, otherwise with its date. */
export const formatUntil = (at: Ms, now: Ms): string => (at - now < DAY_MS ? formatTime(at) : formatDateTime(at));

/**
 * When the reason ends, if that is known and its text doesn't say it already. The daemon writes
 * most ends into the text; a pause of the owner's own has only the time.
 */
export const missingEnd = ({ text, until }: Pick<WaitReason, 'text' | 'until'>, now: Ms): string | null =>
  until === null || until <= now || text.includes(formatDaemonTime(until)) ? null : formatUntil(until, now);
