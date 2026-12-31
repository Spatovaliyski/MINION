import type { Ms } from '@orc/contracts';

const dateTime = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' });
const time = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const relative = new Intl.RelativeTimeFormat('en-US', { style: 'short' });
const present = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });

/** "Jan 5, 01:22", in the viewer's time zone. */
export const formatDateTime = (at: Ms): string => dateTime.format(at);

/** "March 30, 2029", for what is months away. */
export const formatDate = (at: Ms): string => date.format(at);

/** "01:22". */
export const formatTime = (at: Ms): string => time.format(at);

/** How long ago, in the largest whole unit: "now", "22 min. ago", "3 hr. ago". */
export const formatAge = (at: Ms, now: Ms): string => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes === 0) return present.format(0, 'second');
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 60 * 24) return relative.format(-Math.floor(minutes / 60), 'hour');
  return relative.format(-Math.floor(minutes / (60 * 24)), 'day');
};
