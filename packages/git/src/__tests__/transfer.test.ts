import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { transferProblem } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';
import { BASE_REF, createTransferBench, TASK, REF, type TransferBench } from './transferBench.ts';

/** `f.repo` is the main, `copy` what a helper keeps of it. */
let f: Fixture;
let git: TransferBench['git'];
let copy: TransferBench['copy'];
let quarantine: TransferBench['quarantine'];
let one: TransferBench['one'];
let pieces: TransferBench['pieces'];
let send: TransferBench['send'];
let receive: TransferBench['receive'];
let refused: TransferBench['refused'];
let atHelper: TransferBench['atHelper'];
let back: TransferBench['back'];
beforeEach(async () => {
  f = createFixture();
  ({ git, copy, quarantine, one, pieces, send, receive, refused, atHelper, back } = await createTransferBench(f));
});
afterEach(() => f.clean());

describe('a project and the work on it', () => {
  it('goes to a helper and back, with the same ids and only what is new', async () => {
    const unpushed = f.commit(f.repo, { 'b/Мой.txt': 'not online\n' }, 'unpushed');
    f.commit(f.repo, { 'later.txt': 'x' });
    f.raw(f.repo, 'branch', 'secret');
    f.raw(f.repo, 'reset', '-q', '--hard', unpushed);

    const first = await send(f.repo, [unpushed]);
    expect([first.bytes, first.sha256, first.commits]).toEqual([first.data.length, createHash('sha256').update(first.data).digest('hex'), 2]);
    await receive(copy, { pack: pieces(first.data), refs: [{ ref: BASE_REF, head: unpushed, expected: null }], base: null });
    expect(f.raw(copy, 'rev-parse', BASE_REF)).toBe(unpushed);
    expect(f.raw(copy, 'log', '--format=%s', BASE_REF)).toBe('unpushed\nfirst');
    expect(f.raw(copy, 'rev-list', '--objects', '--all')).toBe(f.raw(f.repo, 'rev-list', '--objects', unpushed));
    expect(await git.receivedHeads(copy, 10)).toEqual([unpushed]);

    const dir = f.tree('helper');
    await git.addWorktree(copy, dir, TASK, unpushed);
    expect(f.read(dir, 'b/Мой.txt')).toBe('not online\n');
    f.put(dir, { 'a.txt': 'from the helper\n' });
    const work = (await git.commitAll(dir, 'work', TASK))!;
    const result = await send(copy, [work], [unpushed]);
    // A commit, its folder and one file.
    expect([result.commits, result.data.readUInt32BE(8)]).toEqual([1, 3]);
    await receive(f.repo, { pack: pieces(result.data), refs: [{ ref: REF, head: work, expected: null }], base: unpushed });
    expect(f.raw(f.repo, 'rev-parse', TASK)).toBe(work);
    expect(f.raw(f.repo, 'show', `${TASK}:a.txt`)).toBe('from the helper');
    f.raw(f.repo, 'fsck', '--strict');

    // Back to what the base had. The helper sends that file again, although the main has it.
    f.put(dir, { 'a.txt': 'one\ntwo\nthree\n', 'c.txt': 'c' });
    const second = (await git.commitAll(dir, 'second', TASK))!;
    const more = await send(copy, [second], [work]);
    expect(more.commits).toBe(1);
    await receive(f.repo, { pack: one(more.data), refs: [{ ref: REF, head: second, expected: work }], base: unpushed });
    expect(f.raw(f.repo, 'rev-parse', TASK)).toBe(second);
    expect(readdirSync(quarantine())).toEqual([]);
    expect(readdirSync(quarantine('out'))).toEqual([]);
  });

  it('moves several refs at once, or none', async () => {
    const next = f.commit(f.repo, { 'n.txt': 'n' });
    const { data } = await send(f.repo, [f.base, next]);
    const refs = [{ ref: BASE_REF, head: f.base, expected: null }, { ref: REF, head: next, expected: next }];
    expect(await refused(copy, { pack: one(data), refs, base: null })).toBe('moved');
    await receive(copy, { pack: one(data), refs: refs.map(ref => ({ ...ref, expected: null })), base: null });
    expect([f.raw(copy, 'rev-parse', BASE_REF), f.raw(copy, 'rev-parse', REF)]).toEqual([f.base, next]);

    // Nothing new: only the ref moves.
    const empty = await send(f.repo, [f.base], [next, f.base]);
    expect([empty.commits, empty.data.readUInt32BE(8)]).toEqual([0, 0]);
    await receive(copy, { pack: one(empty.data), refs: [{ ref: REF, head: f.base, expected: next }], base: null });
    expect(f.raw(copy, 'rev-parse', REF)).toBe(f.base);
  });

  it('does not tell the other side which commits are here', async () => {
    f.raw(f.repo, 'switch', '-q', '-c', 'secret');
    const secret = f.commit(f.repo, { 's.txt': 'secret' });
    f.raw(f.repo, 'switch', '-q', 'main');
    const plain = await send(f.repo, [f.base]);
    expect((await send(f.repo, [f.base], [secret, 'f'.repeat(40)])).data).toEqual(plain.data);
    await expect(send(f.repo, [f.base], ['--all'])).rejects.toMatchObject({ code: 'invalid' });
    await expect(send(f.repo, ['--all'])).rejects.toMatchObject({ code: 'invalid' });
  });

  it('is not sent beyond a limit, nor from a clone without its history', async () => {
    const error = await send(f.repo, [f.base], [], { maxBytes: 50 }).catch((reason: unknown) => reason);
    expect([transferProblem(error), readdirSync(quarantine('out'))]).toEqual(['too_large', []]);
    f.commit(f.repo, { 'n.txt': 'n' });
    f.raw(f.top, 'clone', '-q', '--depth=1', `file://${f.repo.replaceAll('\\', '/')}`, 'shallow');
    const shallow = path.join(f.top, 'shallow');
    expect(transferProblem(await send(shallow, [f.raw(shallow, 'rev-parse', 'HEAD')]).catch((reason: unknown) => reason))).toBe('shallow');
  });
});

describe('what a crash leaves', () => {
  it('is cleared, and nothing else', async () => {
    const dir = await atHelper();
    const parent = quarantine('crashed');
    const name = `in-${'0'.repeat(32)}`;
    const packs = path.join(f.repo, '.git/objects/pack');
    mkdirSync(packs, { recursive: true });
    f.put(parent, { [`${name}/objects/pack/incoming.pack`]: 'half', [`${name}/target`]: packs, [`out-${'1'.repeat(32)}/pack`]: 'half', 'mine/keep.txt': 'x', 'in-short/keep.txt': 'x' });
    f.put(packs, { [`tmp_pack_${name}`]: 'half', 'tmp_pack_owner': "the owner's" });
    const before = f.raw(f.repo, 'for-each-ref');

    // One that is running now stays.
    f.put(dir, { 'a.txt': 'new\n' });
    const work = (await git.commitAll(dir, 'work', TASK))!;
    const { data } = await send(copy, [work], [f.base]);
    const during = (async function* () {
      yield data.subarray(0, 50);
      await git.clearTransfers(parent);
      yield data.subarray(50);
    })();
    await receive(f.repo, { pack: during, ...back(null, work), quarantine: parent });

    expect(readdirSync(parent).sort()).toEqual(['in-short', 'mine']);
    expect(readdirSync(packs).filter(file => !file.startsWith('pack-'))).toEqual(['tmp_pack_owner']);
    expect(f.raw(f.repo, 'for-each-ref', '--exclude=refs/heads/minion')).toBe(before);
    await git.clearTransfers(quarantine('never there'));
  });

  it('between the objects and the ref changes no ref, and the same pack arrives afterwards', async () => {
    const dir = await atHelper();
    f.put(dir, { 'a.txt': 'new\n' });
    const work = (await git.commitAll(dir, 'work', TASK))!;
    const { data } = await send(copy, [work], [f.base]);
    const { spawn } = f.platform;
    let isCut = true;
    f.platform.spawn = (exe, args, options) => {
      const child = spawn(exe, args, options);
      if (args[0] !== 'update-ref' || !isCut) return child;
      // The commands come in two pieces. MINION ends before the second.
      let count = 0;
      return { ...child, stdin: { write: text => void (++count === 1 && child.stdin.write(text)), end: child.stdin.end } };
    };
    await receive(f.repo, { pack: one(data), ...back(null, work) }).catch(() => {});
    expect(f.raw(f.repo, 'for-each-ref', 'refs/heads/minion')).toBe('');
    expect(f.raw(f.repo, 'cat-file', '-t', work)).toBe('commit');
    isCut = false;

    await receive(f.repo, { pack: one(data), ...back(null, work) });
    expect(f.raw(f.repo, 'rev-parse', TASK)).toBe(work);
    expect(readdirSync(path.join(f.repo, '.git/objects/pack')).filter(file => file.endsWith('.pack'))).toHaveLength(1);
    f.raw(f.repo, 'fsck');
  });
});

it('makes an empty copy without hooks of the owner, and only in an empty folder', async () => {
  const template = path.join(f.top, 'template');
  f.put(template, { 'hooks/post-checkout': '#!/bin/sh\n' });
  const env = { ...f.platform, minimalEnv: (extra?: Record<string, string>) => f.platform.minimalEnv({ ...extra, GIT_TEMPLATE_DIR: template }) };
  const folder = path.join(f.top, 'second');
  await f.git({ platform: env }).makeCopy(folder, 'a'.repeat(64));
  expect(existsSync(path.join(folder, '.git/hooks'))).toBe(false);
  expect(readFileSync(path.join(folder, '.git/config'), 'utf8')).toMatch(/objectformat = sha256/i);
  await expect(git.makeCopy(folder, f.base)).rejects.toMatchObject({ code: 'conflict' });
});

describe('a project that stays', () => {
  it('gets its base branch in an empty copy, with its files, and is moved only forward after that', async () => {
    const newer = f.commit(f.repo, { 'newer.txt': 'x' });
    const { data } = await send(f.repo, [newer]);
    await receive(copy, { pack: one(data), refs: [{ ref: BASE_REF, head: newer, expected: null }], base: null });
    expect(await git.settleBase(copy, 'main', f.base)).toEqual({ ok: true });
    expect(f.raw(copy, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(f.raw(copy, 'status', '--porcelain')).toBe('');
    expect(existsSync(path.join(copy, 'newer.txt'))).toBe(false);

    f.put(copy, { 'newer.txt': 'of the owner' });
    expect(await git.settleBase(copy, 'main', newer)).toMatchObject({ ok: false, why: 'dirty_checkout' });
    expect(f.read(copy, 'newer.txt')).toBe('of the owner');
    rmSync(path.join(copy, 'newer.txt'));
    expect(await git.settleBase(copy, 'main', newer)).toEqual({ ok: true });
    expect(f.read(copy, 'newer.txt')).toBe('x');
    await expect(git.settleBase(copy, '-x', newer)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('says which commits some heads do not bring', async () => {
    const side = f.commit(f.repo, { 'side.txt': 'x' });
    const unknown = 'c'.repeat(40);
    expect(await git.notIn(f.repo, [f.base], [f.base, side, unknown])).toEqual(new Set([side, unknown]));
    expect(await git.notIn(f.repo, [side], [f.base, side])).toEqual(new Set());
    await expect(git.notIn(f.repo, ['--all'], [side])).rejects.toMatchObject({ code: 'invalid' });
  });
});
