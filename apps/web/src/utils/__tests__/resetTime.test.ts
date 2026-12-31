import i18next from 'i18next';
import usage from 'i18n/en/usage';
import { formatReset } from '../resetTime';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = new Date(2026, 11, 31, 21, 30).getTime();

// The real words, as the global test double would only answer with their keys.
const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', initAsync: false, resources: { en: { translation: { usage } } }, interpolation: { escapeValue: false } });

describe('formatReset', () => {
  it.each([
    [5 * 24 * HOUR + 11 * HOUR + 40 * MINUTE, '5d 11h'],
    [24 * HOUR, '1d'],
    [23 * HOUR + 59 * MINUTE, '23h 59min'],
    [HOUR + 30 * MINUTE, '1h 30min'],
    [HOUR, '1h'],
    [25 * MINUTE + 59_000, '25min'],
    [MINUTE - 1, 'less than 1min'],
  ])('should say how long %i ms still are', (ms, left) => {
    expect(formatReset(at, at - ms, i18n.t)).toBe(`Dec 31, 9:30PM (in ${left})`);
  });

  it.each([0, HOUR])('should leave the time left out %i ms after the reset', ms => {
    expect(formatReset(at, at + ms, i18n.t)).toBe('Dec 31, 9:30PM');
  });
});
