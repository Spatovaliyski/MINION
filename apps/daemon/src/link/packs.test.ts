import { describe, expect, it } from 'vitest';
import { LINK_MAX_BINARY_BYTES } from '@orc/contracts';
import { createTurns, inPieces } from './packs.ts';

describe('packs that come in', () => {
  it('take turns: one for each computer, two in all, and nobody waits for one that waits itself', async () => {
    const turns = createTurns(2);
    const log: string[] = [];
    const ends = new Map<string, () => void>();
    const never = new AbortController().signal;
    const begin = (machineId: string, name: string, signal = never) =>
      turns.take(machineId, signal, () => {
        log.push(name);
        return new Promise<void>(resolve => ends.set(name, resolve));
      });
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const all = [begin('a', 'a1'), begin('a', 'a2'), begin('b', 'b1'), begin('c', 'c1')];
    await settle();
    expect(log).toEqual(['a1', 'b1']);
    ends.get('b1')!();
    await settle();
    expect(log).toEqual(['a1', 'b1', 'c1']);

    const gone = new AbortController();
    const given = begin('d', 'd1', gone.signal);
    gone.abort(new Error('not wanted'));
    await expect(given).rejects.toThrow('not wanted');
    ends.get('a1')!();
    await settle();
    expect(log).toEqual(['a1', 'b1', 'c1', 'a2']);
    ends.get('a2')!();
    ends.get('c1')!();
    await Promise.all(all);
    await expect(begin('a', 'a3', AbortSignal.abort(new Error('too late')))).rejects.toThrow('too late');
    expect(log).not.toContain('d1');
  });

  it('are cut into pieces that a message can hold', async () => {
    const sizes: number[] = [];
    for await (const piece of inPieces((async function* () {
      for (const length of [10, 2 * LINK_MAX_BINARY_BYTES, 0, 5]) yield Buffer.alloc(length);
    })())) sizes.push(piece.length);
    expect(sizes).toEqual([LINK_MAX_BINARY_BYTES, LINK_MAX_BINARY_BYTES, 15]);
  });
});
