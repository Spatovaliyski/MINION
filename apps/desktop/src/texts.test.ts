import { describe, expect, it } from 'vitest';
import { texts } from './texts.ts';

describe('texts', () => {
  it('points to the certificate when it is not trusted', () => {
    expect(texts.loadFailed('https://pc.local:4337', -202, 'ERR_CERT_AUTHORITY_INVALID')).toContain('certificate');
  });

  it('says which error it was otherwise', () => {
    expect(texts.loadFailed('https://pc.local:4337', -102, 'ERR_CONNECTION_REFUSED')).toContain('ERR_CONNECTION_REFUSED');
  });
});
