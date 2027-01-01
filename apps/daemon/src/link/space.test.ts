import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { STORAGE_CHECK_MS } from '@orc/contracts';
import { createSpace } from './space.ts';

const made: string[] = [];
afterEach(() => made.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

const setUp = (free: number) => {
  const data = mkdtempSync(path.join(tmpdir(), 'orc-space-'));
  made.push(data);
  const folder = path.join(data, 'link');
  const disk = { free, now: 1 };
  const put = (machineId: string, bytes: number) => {
    mkdirSync(path.join(folder, machineId), { recursive: true });
    writeFileSync(path.join(folder, machineId, 'x'), Buffer.alloc(bytes));
  };
  return { disk, put, space: createSpace({ core: { clock: () => disk.now }, folder, keepFree: 1000, freeDisk: () => disk.free }) };
};

describe('the share of a main', () => {
  it('is half of what it has and what is free above the reserve', async () => {
    const { space, put, disk } = setUp(11_000);
    expect(await space.left('a')).toBe(5000);
    put('b', 4000);
    expect(await space.left('b')).toBe(3000);
    put('c', 10_000);
    await expect(space.left('c')).rejects.toThrow(/at most half/);
    disk.free = 1000;
    await expect(space.left('a')).rejects.toMatchObject({ details: { reason: 'disk' } });
  });

  it('counts what came since it was measured, and measures again after a while or when something was deleted', async () => {
    const { space, put, disk } = setUp(11_000);
    expect(await space.left('a')).toBe(5000);
    space.take('a', 2000, 5000);
    expect(await space.left('a')).toBe(4000);
    put('a', 4000);
    expect(await space.left('a')).toBe(4000);
    disk.now += STORAGE_CHECK_MS + 1;
    expect(await space.left('a')).toBe(3000);
    put('a', 0);
    space.forget('a');
    expect(await space.left('a')).toBe(5000);
  });

  it('ends a pack that grows beyond it, and refuses a file when the disk has filled up meanwhile', async () => {
    const { space, disk } = setUp(11_000);
    const pack = (async function* () {
      for (let i = 0; i < 3; i++) yield Buffer.alloc(2000);
    })();
    let bytes = 0;
    const read = async () => {
      for await (const piece of space.within(pack, 'a', 5000)) bytes += piece.length;
    };
    await expect(read()).rejects.toThrow(/at most half/);
    expect(bytes).toBe(4000);
    expect(() => space.take('a', 100, 99)).toThrow(/at most half/);
    disk.free = 1050;
    expect(() => space.take('a', 100, 5000)).toThrow('The disk is full');
  });
});
