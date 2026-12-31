import { T0 } from '../../testing/fixtures';
import { formatDaemonTime, formatDateTime, formatTime } from '../dateFormat';
import { formatUntil, missingEnd } from '../waitText';

const HOUR = 3_600_000;

describe('formatUntil', () => {
  it('should add the date when it is more than a day away', () => {
    expect(formatUntil(T0 + HOUR, T0)).toBe(formatTime(T0 + HOUR));
    expect(formatUntil(T0 + 48 * HOUR, T0)).toBe(formatDateTime(T0 + 48 * HOUR));
  });
});

describe('missingEnd', () => {
  it('should give the end only when it is ahead and the text does not say it', () => {
    const until = T0 + HOUR;
    expect(missingEnd({ text: 'Paused by you', until }, T0)).toBe(formatTime(until));
    expect(missingEnd({ text: `The quota is used up until ${formatDaemonTime(until)}`, until }, T0)).toBeNull();
    expect(missingEnd({ text: 'Paused by you', until: T0 - 1 }, T0)).toBeNull();
    expect(missingEnd({ text: 'Waits for "Schema"', until: null }, T0)).toBeNull();
  });
});
