import { describe, expect, it } from 'vitest';
import { createStreamRedactor, redact, redactDeep, REDACTED } from './redact.ts';

const KEY = `-----BEGIN RSA PRIVATE KEY-----\n${'MIIEabc+/=\n'.repeat(8)}-----END RSA PRIVATE KEY-----`;
const SECRETS = {
  anthropic: `sk-ant-api03-${'aB3_-'.repeat(8)}`,
  openai: `sk-proj-${'Zz9'.repeat(12)}`,
  github: `ghp_${'a1B2'.repeat(9)}`,
  aws: 'AKIAIOSFODNN7EXAMPLE',
  jwt: `eyJhbGciOiJIUzI1NiJ9.${'eyJzdWIiOiIx'.repeat(3)}.${'abc-_'.repeat(8)}`,
  device: `orc_d_${'x9'.repeat(22)}`,
  key: KEY,
};

const inPieces = (text: string, next: () => number): string => {
  const stream = createStreamRedactor();
  let out = '';
  for (let at = 0; at < text.length; ) {
    const size = next();
    out += stream.push(text.slice(at, at + size));
    at += size;
  }
  return out + stream.end();
};

/** Repeatable, so that a failure can be looked at again. */
const randomSizes = (seed: number, max: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return 1 + (seed % max);
};

describe('redact', () => {
  it.each(Object.entries(SECRETS))('removes a secret of the kind %s and keeps the text around it', (_, secret) => {
    expect(redact(`before ${secret} after`)).toBe(`before ${REDACTED} after`);
  });

  it('leaves ordinary text alone', () => {
    const text = 'The task-force-with-a-very-long-name uses sk-learn, ask-the-owner-for-more-details and eyJ. -----BEGIN CERTIFICATE-----';
    expect(redact(text)).toBe(text);
  });

  it('reaches every string of a JSON value', () => {
    expect(redactDeep({ a: [`x ${SECRETS.github}`], b: { c: 1, d: null } })).toEqual({ a: [`x ${REDACTED}`], b: { c: 1, d: null } });
  });
});

describe('createStreamRedactor', () => {
  const texts = [
    ...Object.values(SECRETS).map(secret => `a ${secret} b "${secret}"\n${secret}`),
    `task-force sk-learn sk- s k ghp_short -----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE----- ${KEY} end`,
    `tail that never ends -----BEGIN PRIVATE KEY-----\nabc`,
    `ends in a prefix gith`,
  ];

  it.each([1, 2, 3, 7, 16, 60])('gives the same result as redacting the whole text, in pieces of %i', size => {
    for (const text of texts) expect(inPieces(text, () => size)).toBe(redact(text));
  });

  it('gives the same result for random pieces', () => {
    for (let seed = 1; seed <= 200; seed++) {
      for (const text of texts) expect(inPieces(text, randomSizes(seed, 40))).toBe(redact(text));
    }
  });

  it('never shows the first part of a secret that is still arriving', () => {
    const stream = createStreamRedactor();
    expect(stream.push(`key: ${SECRETS.anthropic.slice(0, 12)}`)).toBe('key: ');
    expect(stream.push(SECRETS.anthropic.slice(12))).toBe('');
    expect(stream.push(' done')).toBe(`${REDACTED} done`);
  });

  it('passes ordinary text on at once', () => {
    const stream = createStreamRedactor();
    expect(stream.push('Hello wor')).toBe('Hello wor');
    expect(stream.push('ld, all good.')).toBe('ld, all good.');
  });

  it('does not collect a secret without end in memory', () => {
    const stream = createStreamRedactor();
    let out = stream.push('sk-');
    for (let i = 0; i < 100; i++) out += stream.push('a'.repeat(1000));
    out += stream.push(' visible') + stream.end();
    expect(out).toBe(`${REDACTED} visible`);
  });
});
