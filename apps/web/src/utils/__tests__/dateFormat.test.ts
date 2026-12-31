import { formatAge, formatDateTime, formatTime } from 'utils/dateFormat';

const MINUTE = 60_000;
const at = new Date(2027, 0, 5, 1, 22).getTime();

describe('dateFormat', () => {
  it('should use a 24 hour clock', () => {
    expect(formatDateTime(at)).toBe('Jan 5, 01:22');
    expect(formatTime(at)).toBe('01:22');
  });

  it.each([
    [-5 * MINUTE, /^now$/],
    [22 * MINUTE, /22 min.*ago/],
    [3 * 60 * MINUTE + 1, /3 hr.*ago/],
    [49 * 60 * MINUTE, /2 days ago/],
  ])('should name the age %i ms in one unit', (age, text) => {
    expect(formatAge(at, at + age)).toMatch(text);
  });
});
