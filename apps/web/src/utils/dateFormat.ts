import type { Ms } from '@orc/contracts';

const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' });
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' });
const daemonTime = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const relative = new Intl.RelativeTimeFormat('en-US', { style: 'short' });
const present = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });

/** "Jan 5, 1:22AM", in the viewer's time zone. */
export const formatDateTime = (at: Ms): string => `${monthDay.format(at)}, ${formatTime(at)}`;

/** "March 30, 2029", for what is months away. */
export const formatDate = (at: Ms): string => date.format(at);

/** "1:22AM". The space before AM differs between browsers, so it is taken out. */
export const formatTime = (at: Ms): string => time.format(at).replace(/\s/g, '');

/** "01:22", only to find a time in a sentence of the daemon, which writes it so. Never shown. */
export const formatDaemonTime = (at: Ms): string => daemonTime.format(at);

/** How long ago, in the largest whole unit: "now", "22 min. ago", "3 hr. ago". */
export const formatAge = (at: Ms, now: Ms): string => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes === 0) return present.format(0, 'second');
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 60 * 24) return relative.format(-Math.floor(minutes / 60), 'hour');
  return relative.format(-Math.floor(minutes / (60 * 24)), 'day');
};
