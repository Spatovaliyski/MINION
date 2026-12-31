import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { takeLock } from './lock.ts';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), 'orc-lock-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('refuses a second holder, names the first, and is free again after a release', () => {
  const first = takeLock(dir);
  first.announce({ pid: 12, port: 34 });
  expect(() => takeLock(dir)).toThrow(expect.objectContaining({ code: 'conflict', details: { pid: 12, port: 34 } }));
  first.release();
  first.release();
  takeLock(dir).release();
});
