import { phoneName } from '../phoneName';

it.each([
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', 5, 'iPhone'],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, 'iPad'],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0, null],
  ['Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0 Mobile Safari/537.36', 5, 'Android phone'],
  ['Mozilla/5.0 (Linux; Android 16; SM-X900) Chrome/143.0 Safari/537.36', 5, 'Android tablet'],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0, null],
] as const)('should name %s with %i touch points', (userAgent, touchPoints, name) => {
  expect(phoneName(userAgent, touchPoints)).toBe(name);
});
