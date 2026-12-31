import { T0 } from '../../testing/fixtures';
import { formatDateTime, formatTime } from '../dateFormat';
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
    expect(missingEnd({ text: `The quota is used up until ${formatTime(until)}`, until }, T0)).toBeNull();
    expect(missingEnd({ text: 'Paused by you', until: T0 - 1 }, T0)).toBeNull();
    expect(missingEnd({ text: 'Waits for "Schema"', until: null }, T0)).toBeNull();
  });

  it('should not take 11:30PM in the text for 1:30PM', () => {
    const until = new Date(2027, 0, 5, 13, 30).getTime();
    const now = until - HOUR;
    expect(missingEnd({ text: 'Next turn 11:30PM', until }, now)).toBe('1:30PM');
    expect(missingEnd({ text: 'Next turn 1:30PM', until }, now)).toBeNull();
    expect(missingEnd({ text: 'Next turn Tue, Jan 5, 1:30PM', until }, now)).toBeNull();
    expect(missingEnd({ text: '1:30PM is the next try', until }, now)).toBeNull();
  });
});
