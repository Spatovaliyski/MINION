import type { Ms } from '@orc/contracts';

/**
 * A moment as the owner reads it: "1:22AM" today, "Sat, Jan 3, 1:22AM" on another day. Never
 * relative ("in 5 minutes"), because such a text would change on every pass of the scheduler.
 * The time zone is that of the computer unless given.
 */
export const clockTime = (at: Ms, now: Ms, timeZone?: string): string => {
  const parts = (moment: Ms) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: 'h12',
      })
        .formatToParts(moment)
        .map(part => [part.type, part.value]),
    );
  const then = parts(at);
  const today = parts(now);
  const time = `${then.hour}:${then.minute}${then.dayPeriod}`;
  const sameDay = then.day === today.day && then.month === today.month && then.year === today.year;
  return sameDay ? time : `${then.weekday}, ${then.month} ${then.day}, ${time}`;
};
