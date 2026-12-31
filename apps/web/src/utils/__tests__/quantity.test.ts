import { formatBytes, formatElapsed, formatGigabytes, formatMinutes, formatShare, formatTokens, formatTokensShort } from '../quantity';

it.each([
  [2 * 1024 ** 3, '2.0 GB'],
  [5 * 1024 ** 2, '5 MB'],
  [100, 'under 1 MB'],
  [0, '0 MB'],
])('should write a size of %d bytes as %s', (bytes, text) => {
  expect(formatBytes(bytes)).toBe(text);
});

it.each([
  [5.94 * 1024 ** 3, '5.9 GB'],
  [34.4 * 1024 ** 3, '34 GB'],
  [0, '0.0 GB'],
])('should write %d bytes as %s', (bytes, text) => {
  expect(formatGigabytes(bytes)).toBe(text);
});

it.each([
  [950, '950'],
  [48_213, '48,200'],
  [1_948_700, '1,950,000'],
])('should write %d tokens as %s', (count, text) => {
  expect(formatTokens(count)).toBe(text);
});

it.each([
  [950, '950'],
  [48_213, '48.2k'],
  [184_000, '184k'],
  [1_240_000, '1.24M'],
])('should write %d tokens in a table as %s', (count, text) => {
  expect(formatTokensShort(count)).toBe(text);
});

it.each([
  [7_400, '0:07'],
  [750_000, '12:30'],
  [3_729_000, '1:02:09'],
  [-5_000, '0:00'],
])('should write %d ms as %s', (ms, text) => {
  expect(formatElapsed(ms)).toBe(text);
});

it.each([
  [59_000, '<1 min'],
  [240_000, '4 min'],
  [3_600_000, '1 h'],
  [7_500_000, '2 h 5 min'],
  [-5_000, '<1 min'],
])('should write %d ms in minutes as %s', (ms, text) => {
  expect(formatMinutes(ms)).toBe(text);
});

it('should give a share with one decimal, so that small parts of a whole differ', () => {
  expect([formatShare(0.5805), formatShare(0.009), formatShare(0)]).toEqual(['58.1%', '0.9%', '0.0%']);
});
