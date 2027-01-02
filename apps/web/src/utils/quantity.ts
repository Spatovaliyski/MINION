import type { Ms } from '@orc/contracts';

const GB = 1024 ** 3;

/** "5.9 GB", without the decimal from 10 GB up. */
export const formatGigabytes = (bytes: number): string => {
  const value = bytes / GB;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} GB`;
};

/** How much is taken of what there is, in percent. */
export const usedShare = (free: number, total: number): number => (total > 0 ? ((total - free) / total) * 100 : 0);

const MB = 1024 ** 2;

/** Like formatGigabytes, but small things stay readable: "5 MB", "under 1 MB", "0 MB". */
export const formatBytes = (bytes: number): string => {
  if (bytes >= GB) return formatGigabytes(bytes);
  if (bytes > 0 && bytes < MB) return 'under 1 MB';
  return `${Math.round(bytes / MB)} MB`;
};

const tokens = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 });

/** "48,200". Rounded, because nobody compares the last digits of such numbers. */
export const formatTokens = (count: number): string => tokens.format(count);

/** "<1 min", "12 min", "2 h 5 min". For a card, where seconds would only distract. Never negative. */
export const formatMinutes = (ms: Ms): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes === 0) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  const hours = `${Math.floor(minutes / 60)} h`;
  return rest === 0 ? hours : `${hours} ${rest} min`;
};

/** "42 s", and from a minute on as `formatMinutes`. For work that is over. */
export const formatSpan = (ms: Ms): string => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : formatMinutes(ms));

const shortTokens = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });

/** "184k", "1.24M": for the columns of a table, which have little room on a phone. */
export const formatTokensShort = (count: number): string => shortTokens.format(count).replace('K', 'k');

const share = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "58.1%" of 0.581. */
export const formatShare = (value: number): string => share.format(value);

/** "0:07", "12:30", "1:02:09". Never negative, as a phone's clock may run behind the PC's. */
export const formatElapsed = (ms: Ms): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
};
