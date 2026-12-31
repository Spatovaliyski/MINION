import { createHash, randomBytes, randomInt } from 'node:crypto';
import { TYPED_CODE_ALPHABET } from '@orc/contracts';

// The prefixes make our own tokens recognisable for the redaction, see redact.ts.
export const newDeviceToken = (): string => `orc_d_${randomBytes(32).toString('base64url')}`;
export const newAgentToken = (): string => `orc_a_${randomBytes(32).toString('base64url')}`;
export const newOneTimeCode = (): string => randomBytes(32).toString('base64url');

/** Short enough to type: 40 bits, which is plenty for a few minutes with a limit on attempts. */
export const newTypedCode = (): string => {
  const four = () => Array.from({ length: 4 }, () => TYPED_CODE_ALPHABET[randomInt(TYPED_CODE_ALPHABET.length)]).join('');
  return `${four()}-${four()}`;
};

/** Tokens are random and long, so a plain hash is enough: there is nothing to guess. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
