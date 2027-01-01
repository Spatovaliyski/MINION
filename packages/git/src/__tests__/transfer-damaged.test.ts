import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Sha } from '@orc/contracts';
import { RETURNED_LIMITS, type ReceiveOptions } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';
import { createTransferBench, TASK, type TransferBench } from './transferBench.ts';

/** Packs that are broken, incomplete or too large. `copy` sends, `f.repo` receives. */
let f: Fixture;
let git: TransferBench['git'];
let copy: TransferBench['copy'];
let one: TransferBench['one'];
let pieces: TransferBench['pieces'];
let send: TransferBench['send'];
let receive: TransferBench['receive'];
let refused: TransferBench['refused'];
let store: TransferBench['store'];
let tree: TransferBench['tree'];
let commitOf: TransferBench['commitOf'];
let packOf: TransferBench['packOf'];
let plumb: TransferBench['plumb'];
let atHelper: TransferBench['atHelper'];
let back: TransferBench['back'];
beforeEach(async () => {
  f = createFixture();
  ({ git, copy, one, pieces, send, receive, refused, store, tree, commitOf, packOf, plumb, atHelper, back } = await createTransferBench(f));
});
afterEach(() => f.clean());

describe('a pack that is not what it should be', () => {
  let work: Sha;
  let data: Buffer;
  beforeEach(async () => {
    const dir = await atHelper();
    f.put(dir, { 'a.txt': 'new\n', 'big.txt': Buffer.alloc(300_000, 'text ').toString() });
    work = (await git.commitAll(dir, 'work', TASK))!;
    data = (await send(copy, [work], [f.base])).data;
  });
  const attempt = (pack: Uint8Array, more: Partial<ReceiveOptions> = {}) => refused(f.repo, { pack: pieces(pack), ...back(null, work), ...more });

  it('is refused when cut off, damaged or something else', async () => {
    const flipped = Buffer.from(data);
    flipped[60]! ^= 0xff;
    expect(await attempt(data.subarray(0, data.length - 30))).toBe('damaged');
    expect(await attempt(data.subarray(0, 8))).toBe('damaged');
    expect(await attempt(Buffer.alloc(0))).toBe('damaged');
    expect(await attempt(flipped)).toBe('damaged');
    expect(await attempt(Buffer.concat([data, Buffer.from('more')]))).toBe('damaged');
    expect(await attempt(Buffer.from('<html>this is no pack</html>'))).toBe('damaged');
    // The same pack is fine afterwards.
    await receive(f.repo, { pack: one(data), ...back(null, work) });
  });

  it('is refused when something is missing or too much', async () => {
    const ids = f.raw(copy, 'rev-list', '--objects', '--no-object-names', work, `^${f.base}`).split('\n');
    const blob = f.raw(copy, 'rev-parse', `${work}:big.txt`);
    expect(ids).toContain(blob);
    expect(await attempt(packOf(copy, ids.filter(id => id !== blob)))).toBe('damaged');
    expect(await attempt(packOf(copy, ids.filter(id => id !== work)))).toBe('damaged');
    expect(await attempt(packOf(copy, [...ids, store(copy, 'blob', 'smuggled')]))).toBe('damaged');
    const tag = store(copy, 'tag', `object ${work}\ntype commit\ntag v1\ntagger X <x@example.com> 1700000000 +0000\n\nx\n`);
    expect(await attempt(packOf(copy, [...ids, tag]))).toBe('damaged');
    expect(await attempt(packOf(copy, [...ids, tag]), back(null, tag))).toBe('damaged');
    // Thin: made against a file that the receiver would have to add by itself.
    const changed = commitOf(copy, tree(copy, [['100644', 'big.txt', store(copy, 'blob', `${Buffer.alloc(300_000, 'text ').toString()}!`)]]), work);
    const thin = plumb(copy, `${changed}\n^${work}\n`, 'pack-objects', '--revs', '--thin', '--stdout', '-q');
    await receive(f.repo, { pack: one(data), ...back(null, work) });
    expect(await refused(f.repo, { pack: one(thin), ...back(work, changed) })).toBe('damaged');
  });

  it('is refused when it does not build on the base, whatever this repository pretends', async () => {
    const orphan = f.raw(copy, 'commit-tree', '-m', 'orphan', `${work}^{tree}`);
    const pack = packOf(copy, f.raw(copy, 'rev-list', '--objects', '--no-object-names', orphan).split('\n'));
    expect(await attempt(pack, back(null, orphan))).toBe('damaged');
    writeFileSync(path.join(f.repo, '.git/info/grafts'), `${orphan} ${f.base}\n`);
    expect(await attempt(pack, back(null, orphan))).toBe('damaged');
  });

  it('is refused over each limit', async () => {
    const limit = (limits: Partial<typeof RETURNED_LIMITS>) => attempt(data, { limits: { ...RETURNED_LIMITS, ...limits } });
    expect(await limit({ packBytes: data.length - 1 })).toBe('too_large');
    expect(await limit({ totalBytes: 300_000 })).toBe('too_large');
    expect(await limit({ fileBytes: 299_999 })).toBe('too_large');
    expect(await limit({ entries: 3 })).toBe('too_large');
    const second = commitOf(copy, f.raw(copy, 'rev-parse', `${work}^{tree}`), work);
    const two = await send(copy, [second], [f.base]);
    expect(await attempt(two.data, { ...back(null, second), limits: { ...RETURNED_LIMITS, commits: 1 } })).toBe('too_large');
    await receive(f.repo, { pack: one(data), ...back(null, work), limits: { packBytes: data.length, totalBytes: 301_000, fileBytes: 300_000, entries: 4, commits: 1 } });
  });

  it('is refused when a few bytes unpack to far more than the limit', async () => {
    const bomb = store(copy, 'blob', Buffer.alloc(200 * 1024 ** 2));
    // Changed at the end, so Git stores it as a difference: made whole in memory to be checked.
    const delta = store(copy, 'blob', Buffer.concat([Buffer.alloc(200 * 1024 ** 2), Buffer.from('x')]));
    const head = commitOf(copy, tree(copy, [['100644', 'bomb', bomb], ['100644', 'delta', delta]]), f.base);
    const pack = (await send(copy, [head], [f.base])).data;
    expect(pack.length).toBeLessThan(1024 ** 2);
    expect(await attempt(pack, back(null, head))).toBe('too_large');
    expect(await attempt(pack, { ...back(null, head), limits: { ...RETURNED_LIMITS, fileBytes: 1024 ** 2 } })).toBe('too_large');
  });

  it('leaves nothing when the disk is full, the sender goes away or the work is not wanted any more', async () => {
    expect(await attempt(data, { keepFree: Number.MAX_SAFE_INTEGER })).toBe('disk');
    const breaking = (error: Error) =>
      (async function* () {
        yield data.subarray(0, 100);
        throw error;
      })();
    expect(await attempt(data, { pack: breaking(Object.assign(new Error('write'), { code: 'ENOSPC' })) })).toBe('disk');
    expect(await attempt(data, { pack: breaking(new Error('gone')) })).toMatchObject({ message: 'gone' });

    const stop = new AbortController();
    const silent = (async function* () {
      yield data.subarray(0, 100);
      setTimeout(() => stop.abort(new Error('not wanted')), 50);
      await new Promise(() => {});
    })();
    expect(await attempt(data, { pack: silent, signal: stop.signal })).toMatchObject({ message: 'not wanted' });
  });
});
