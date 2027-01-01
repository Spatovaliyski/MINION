import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { link } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { movePackIn } from '../quarantine.ts';

vi.mock('node:fs/promises', async () => {
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...real, link: vi.fn(real.link) };
});

let top: string;
beforeEach(() => {
  top = mkdtempSync(path.join(os.tmpdir(), 'orc-quarantine-'));
  mkdirSync(path.join(top, 'in-1'));
  writeFileSync(path.join(top, 'in-1', 'incoming.pack'), 'pack');
  // As Git leaves it.
  writeFileSync(path.join(top, 'in-1', 'incoming.idx'), 'index', { mode: 0o444 });
});
afterEach(() => {
  vi.mocked(link).mockReset();
  rmSync(top, { recursive: true, force: true });
});

const move = () => movePackIn(path.join(top, 'in-1'), path.join(top, 'in-1', 'incoming.pack'), 'abc', path.join(top, 'objects'), 0);
const there = () => readdirSync(path.join(top, 'objects', 'pack')).sort();

it('copies a pack to a repository on another disk, and never shows half of one', async () => {
  vi.mocked(link).mockRejectedValue(Object.assign(new Error('other disk'), { code: 'EXDEV' }));
  await move();
  expect(there()).toEqual(['pack-abc.idx', 'pack-abc.pack']);
  expect(readFileSync(path.join(top, 'objects', 'pack', 'pack-abc.idx'), 'utf8')).toBe('index');
  await move();
  expect(link).toHaveBeenCalledTimes(2);
});

it('finishes what a crash cut off between the two files', async () => {
  vi.mocked(link).mockRejectedValue(Object.assign(new Error('other disk'), { code: 'EXDEV' }));
  mkdirSync(path.join(top, 'objects', 'pack'), { recursive: true });
  writeFileSync(path.join(top, 'objects', 'pack', 'pack-abc.pack'), 'pack');
  await move();
  expect(there()).toEqual(['pack-abc.idx', 'pack-abc.pack']);
});
