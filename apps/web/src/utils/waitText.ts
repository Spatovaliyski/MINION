import type { Ms, WaitReason } from '@orc/contracts';
import { formatDateTime, formatTime } from './dateFormat';

const DAY_MS = 24 * 60 * 60 * 1000;

/** "1:22AM" within a day, otherwise with its date. */
export const formatUntil = (at: Ms, now: Ms): string => (at - now < DAY_MS ? formatTime(at) : formatDateTime(at));

/** No digit may stand before the time, or "1:30PM" would be found in "11:30PM". */
const saysTime = (text: string, at: Ms): boolean => new RegExp(`(?<!\\d)${formatTime(at)}`).test(text);

/**
 * When the reason ends, if that is known and its text doesn't say it already. The daemon writes
 * most ends into the text; a pause of the owner's own has only the time.
 */
export const missingEnd = ({ text, until }: Pick<WaitReason, 'text' | 'until'>, now: Ms): string | null =>
  until === null || until <= now || saysTime(text, until) ? null : formatUntil(until, now);
