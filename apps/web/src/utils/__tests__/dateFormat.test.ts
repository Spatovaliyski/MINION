import { formatAge, formatDateTime, formatTime } from 'utils/dateFormat';

const MINUTE = 60_000;
const at = new Date(2027, 0, 5, 1, 22).getTime();

describe('dateFormat', () => {
  it('should use AM and PM without a space or a leading zero', () => {
    expect(formatDateTime(at)).toBe('Jan 5, 1:22AM');
    expect(formatTime(at)).toBe('1:22AM');
  });

  it.each([
    [0, '12:00AM'],
    [12, '12:00PM'],
    [21, '9:00PM'],
  ])('should name hour %i as %s', (hour, text) => {
    expect(formatTime(new Date(2027, 0, 5, hour).getTime())).toBe(text);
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
