import type { Ms } from '@orc/contracts';

/**
 * A moment as the owner reads it: "01:22" today, "Sat 3 Jan, 01:22" on another day. Never
 * relative ("in 5 minutes"), because such a text would change on every pass of the scheduler.
 * The time zone is that of the computer unless given.
 */
export const clockTime = (at: Ms, now: Ms, timeZone?: string): string => {
  const parts = (moment: Ms) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone,
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(moment)
        .map(part => [part.type, part.value]),
    );
  const then = parts(at);
  const today = parts(now);
  const time = `${then.hour}:${then.minute}`;
  const sameDay = then.day === today.day && then.month === today.month && then.year === today.year;
  return sameDay ? time : `${then.weekday} ${then.day} ${then.month}, ${time}`;
};
