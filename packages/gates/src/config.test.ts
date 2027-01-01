import { CONFIG_FILE, MANUAL_PATHS, OrcError, type ProjectConfig } from '@orc/contracts';
import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.ts';

const reasons = (json: string): string => {
  try {
    parseConfig(json);
  } catch (error) {
    expect(error).toBeInstanceOf(OrcError);
    expect((error as OrcError).code).toBe('invalid');
    return (error as OrcError).message;
  }
  throw new Error('It was accepted');
};

const file = (value: unknown) => JSON.stringify(value);
const unit = { name: 'unit', run: 'pnpm test' };

describe('parseConfig', () => {
  it('gives a config without gates when there is no file', () => {
    const config: ProjectConfig = parseConfig(null);
    expect(config).toMatchObject({ baseBranch: 'main', setup: null, setupTimeoutSec: 900, gates: [], protectedPaths: [CONFIG_FILE, ...MANUAL_PATHS, '.github/**', '**/.env*'] });
    expect(config.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads a file, also one with a byte order mark as PowerShell writes it', () => {
    expect(parseConfig('﻿' + file({ baseBranch: 'dev', gates: [unit] }))).toMatchObject({
      baseBranch: 'dev',
      gates: [{ ...unit, timeoutSec: 900, exclusive: false }],
    });
  });

  it('keeps the hash when only the writing differs', () => {
    const a = parseConfig(file({ gates: [unit], protectedPaths: ['b/**', 'a/**'] }));
    const b = parseConfig(
      `{ "protectedPaths": ["a/**", "${CONFIG_FILE}", "b/**"], "$schema": "x",
         "gates": [{ "exclusive": false, "run": "pnpm test", "timeoutSec": 900, "name": "unit" }], "baseBranch": "main", "setupTimeoutSec": 900, "setup": null }`,
    );
    expect(b.hash).toBe(a.hash);
    expect(parseConfig('{}').hash).toBe(parseConfig(null).hash);
  });

  it('keeps the hash when a gate only runs at another time, because its results prove the same', () => {
    const late = parseConfig(file({ gates: [{ ...unit, beforeReview: false }] }));
    expect(late.gates).toMatchObject([{ beforeReview: false }]);
    expect(late.hash).toBe(parseConfig(file({ gates: [unit] })).hash);
  });

  it.each([
    ['the command', { gates: [{ ...unit, run: 'pnpm test2' }] }],
    ['the timeout', { gates: [{ ...unit, timeoutSec: 1 }] }],
    ['the setup', { gates: [unit], setup: 'pnpm i' }],
    ['the time limit of the setup', { gates: [unit], setupTimeoutSec: 60 }],
    ['the order of the gates', { gates: [{ name: 'b', run: 'b' }, unit] }],
    ['the protected paths', { gates: [unit], protectedPaths: ['x'] }],
  ])('changes the hash with %s', (_, other) => {
    expect(parseConfig(file(other)).hash).not.toBe(parseConfig(file({ gates: [unit, { name: 'b', run: 'b' }] })).hash);
    expect(parseConfig(file(other)).hash).not.toBe(parseConfig(file({ gates: [unit] })).hash);
  });

  it('says where broken JSON is, without repeating the file', () => {
    const message = reasons('{\n  "gates": [],\n  "setup": secretvalue\n}');
    expect(message).toContain(CONFIG_FILE);
    expect(message).toContain('line 3, column 12');
    expect(message).not.toContain('secretvalue');
  });

  it.each(['', '{', '{"a":1,}', '// c\n{}', '{} {}', '{"a":"\u0001"}', 'nul'])('refuses broken JSON %j with a position', json => {
    expect(reasons(json)).toMatch(/line \d+, column \d+/);
  });

  it('refuses a key that appears twice, which would silently drop the first', () => {
    expect(reasons('{"gates": [{"name":"a","run":"b"}], "gates": []}')).toContain('"gates" appears twice');
  });

  it.each([
    ['a misspelled key', { gate: [] }, 'gate'],
    ['a wrong type, with its place', { gates: [{ name: 'a', run: 5 }] }, 'gates[0].run'],
    ['two gates with one name', { gates: [unit, unit] }, 'own name'],
    ['a command of several lines, of which cmd.exe would run only the first', { gates: [{ name: 'a', run: 'echo\nexit 1' }] }, 'one line'],
    ['a setup of several lines', { setup: 'a\r\nb' }, 'one line'],
    ['a command with a NUL character', { gates: [{ name: 'a', run: 'a\0b' }] }, 'NUL'],
    ['a setup without a time limit', { setup: 'a', setupTimeoutSec: 0 }, 'setupTimeoutSec'],
    ['a protected path with backslashes, which would match nothing', { protectedPaths: ['infra\\**'] }, 'forward slashes'],
    ['a negated protected path', { protectedPaths: ['!infra/**'] }, '!'],
    ['a base branch that Git would read as an option', { baseBranch: '-f' }, 'baseBranch'],
    ['a list instead of an object', [], 'object'],
  ])('refuses %s', (_, value, expected) => {
    expect(reasons(file(value))).toContain(expected);
  });
});
