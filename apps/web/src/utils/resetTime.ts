import type { Ms } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { formatDateTime } from './dateFormat';

/** How long `ms` still is, in whole minutes rounded down. From a day on the minutes don't matter. */
export const timeLeft = (ms: number, t: TFunction): string => {
  const total = Math.floor(ms / 60_000);
  if (total < 1) return t('usage.left.under_minute');
  const days = Math.floor(total / (24 * 60));
  const hours = Math.floor(total / 60) % 24;
  const minutes = total % 60;
  if (days > 0) return t(hours > 0 ? 'usage.left.days_hours' : 'usage.left.days', { days, hours });
  if (hours === 0) return t('usage.left.minutes', { minutes });
  return t(minutes > 0 ? 'usage.left.hours_minutes' : 'usage.left.hours', { hours, minutes });
};

/** "Dec 31, 9:30PM (in 1h 30min)": when a limit resets. Only the date and time once that has passed. */
export const formatReset = (at: Ms, now: Ms, t: TFunction): string => {
  const time = formatDateTime(at);
  return at > now ? t('usage.time_left', { time, left: timeLeft(at - now, t) }) : time;
};
