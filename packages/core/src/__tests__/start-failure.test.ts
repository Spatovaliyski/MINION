import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { errorKindSchema, turnOutcomeSchema } from '@orc/contracts';
import { startFailure } from '../index.ts';

const failed = { outcome: 'error', errorKind: 'process', reason: 'No program', hadOutput: false } as const;
const signature = (reason: string) => startFailure({ ...failed, reason })?.signature;

describe('startFailure', () => {
  it('counts only an unexplained failure before the agent said anything', () => {
    const counted = turnOutcomeSchema.options.flatMap(outcome =>
      errorKindSchema.options.flatMap(errorKind => (startFailure({ ...failed, outcome, errorKind }) ? [`${outcome} ${errorKind}`] : [])),
    );
    expect(counted.sort()).toEqual(['error other', 'error process', 'error sandbox']);
    expect(startFailure({ ...failed, hadOutput: true })).toBeNull();
  });

  it('keeps the reason readable and copes without one', () => {
    expect(startFailure({ ...failed, reason: ' Exit code 7 \n' })?.reason).toBe('Exit code 7');
    expect(startFailure({ ...failed, errorKind: null, reason: null })).toEqual({ signature: 'other: no reason was given', reason: 'No reason was given' });
  });

  it.each([
    ['exit codes', 'Codex stopped with exit code 1', 'Codex stopped with exit code 3221225781'],
    ['ids', 'Session 0b9f2c1e-7a7e-4b52-9d0e-6f1f7f0c2a11 failed', 'Session f3a1c2d4-11aa-4c3d-8e2f-000000000001 failed'],
    ['an id without a digit', 'Commit abcdefab is gone', 'Commit 1b2c3d4e is gone'],
    ['numbers with separators', 'Only 1,234.5 MB left', 'Only 999 MB left'],
    ['times', 'Failed at 2026-12-29T17:49:48.123Z', 'Failed at 2027-01-02T03:04:05Z'],
    ['ports', 'connect ECONNREFUSED 127.0.0.1:53211', 'connect ECONNREFUSED 127.0.0.1:4999'],
    ['Windows paths', String.raw`spawn C:\homes\a1\claude.exe ENOENT`, String.raw`spawn D:\x\y\z\claude.exe ENOENT`],
    ['paths with spaces', String.raw`spawn C:\Program Files\Claude\claude.exe ENOENT`, String.raw`spawn C:\apps\claude.exe ENOENT`],
    ['quoted paths', `Can't open "C:\\My own files\\a b\\x.toml" now`, `Can't open "/etc/x.toml" now`],
    ['paths in single quotes', "ENOENT: no such file, open '/home/me/my own dir/a'", "ENOENT: no such file, open '/x'"],
    ['addresses', 'No answer from http://127.0.0.1:1/mcp', 'No answer from http://127.0.0.1:22/mcp'],
    ['line breaks and case', 'Could not start\r\n  the agent', 'could not start the Agent'],
  ])('sees through %s', (_, a, b) => expect(signature(a)).toBe(signature(b)));

  it('tells different causes apart', () => {
    const reasons = ['Codex could not start', 'Codex could not connect', 'spawn C:\\a ENOENT', 'spawn C:\\a EACCES', 'Exit code 1'];
    expect(new Set(reasons.map(signature)).size).toBe(reasons.length);
    expect(startFailure({ ...failed, errorKind: 'sandbox' })?.signature).not.toBe(startFailure(failed)?.signature);
  });

  it('is short and quick whatever a program printed', async () => {
    const start = performance.now();
    for (const text of ['a', 'a-', '/', '"', "'/", '1', '`/ ', '<path>']) expect(signature(text.repeat(200_000))?.length).toBeLessThanOrEqual(300);
    expect(performance.now() - start).toBeLessThan(1000);
    await fc.assert(fc.property(fc.string({ unit: 'binary' }), fc.nat(), fc.nat(), (text, a, b) => void expect(signature(`${text} ${a} x`)).toBe(signature(`${text} ${b} x`))));
  });
});
