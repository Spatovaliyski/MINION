import { isWebLink } from 'utils/webLink';
import { describe, expect, it } from 'vitest';

describe('isWebLink', () => {
  it.each(['https://example.com/a', 'http://localhost:5173/', 'mailto:ann@example.com', 'https://minion.localhost.example.com'])('should allow %s', href => {
    expect(isWebLink(href)).toBe(true);
  });

  it.each([undefined, 'src/app.ts', 'javascript:alert(1)', 'http://', 'http://minion.localhost:5173/', 'http://MINION.localhost.:5173/', 'http://x@minion.localhost/', 'http://a.minion.localhost/', 'http://%6dinion.localhost/'])(
    'should refuse %s',
    href => {
      expect(isWebLink(href)).toBe(false);
    },
  );
});
