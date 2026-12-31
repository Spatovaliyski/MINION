import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readChoice, writeChoice } from './choice.ts';

const folder = mkdtempSync(path.join(os.tmpdir(), 'choice-'));
const file = path.join(folder, 'choice.json');
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('choice', () => {
  it('is empty before the first one', () => {
    expect(readChoice(path.join(folder, 'missing.json'))).toBeNull();
  });

  it.each([{ mode: 'local' } as const, { mode: 'remote', origin: 'https://pc.local:4337' } as const])('keeps %o', choice => {
    writeChoice(file, choice);
    expect(readChoice(file)).toEqual(choice);
  });

  it.each(['', 'null', '{"mode":"other"}', '{"mode":"remote"}', '{"mode":"remote","origin":"http://pc.local"}'])('asks again after %j', text => {
    writeFileSync(file, text);
    expect(readChoice(file)).toBeNull();
  });
});
