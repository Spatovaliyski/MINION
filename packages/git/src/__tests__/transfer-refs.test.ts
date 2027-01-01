import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Sha } from '@orc/contracts';
import { taskRef, transferProblem } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';
import { createTransferBench, TASK, REF, type TransferBench } from './transferBench.ts';

/** Where commits may arrive. `copy` sends, `f.repo` receives. */
let f: Fixture;
let git: TransferBench['git'];
let copy: TransferBench['copy'];
let one: TransferBench['one'];
let send: TransferBench['send'];
let receive: TransferBench['receive'];
let refused: TransferBench['refused'];
let atHelper: TransferBench['atHelper'];
let back: TransferBench['back'];
beforeEach(async () => {
  f = createFixture();
  ({ git, copy, one, send, receive, refused, atHelper, back } = await createTransferBench(f));
});
afterEach(() => f.clean());

describe('where commits may arrive', () => {
  let work: Sha;
  let data: Buffer;
  beforeEach(async () => {
    const dir = await atHelper();
    f.put(dir, { 'a.txt': 'new\n' });
    work = (await git.commitAll(dir, 'work', TASK))!;
    data = (await send(copy, [work], [f.base])).data;
  });
  const to = (ref: string, expected: Sha | null = null) => refused(f.repo, { pack: one(data), refs: [{ ref, head: work, expected }], base: f.base });

  it('is only the part that is meant for them', async () => {
    const places = ['refs/heads/main', 'refs/heads/other', 'refs/heads/minion', 'refs/heads/minion/', 'refs/heads/minion/a/b', 'refs/heads/minion/../main', 'refs/heads/minion/x.lock'];
    for (const ref of [...places, 'refs/tags/minion/x', 'refs/remotes/origin/main', 'HEAD', 'refs/minion/aside/x', 'refs/heads/Minion/x', 'refs/heads/minion/x\nupdate refs/heads/main']) {
      expect(await to(ref)).toBe('ref');
    }
    expect(await refused(f.repo, { pack: one(data), refs: ['minion/t1', 'minion/T1'].map(name => ({ ref: taskRef(name), head: work, expected: null })), base: f.base })).toBe('ref');
  });

  it('is never a branch that stands for another one, or another spelling of one', async () => {
    f.raw(f.repo, 'symbolic-ref', REF, 'refs/heads/main');
    expect(await to(REF, f.base)).toBe('ref');
    f.raw(f.repo, 'symbolic-ref', '-d', REF);
    f.raw(f.repo, 'branch', 'minion/T1-Work');
    expect(await to(REF, f.base)).toBe('ref');
  });

  it('is never a branch that is checked out, also in the middle of a rebase', async () => {
    const dir = f.tree('main');
    await git.addWorktree(f.repo, dir, TASK, f.base);
    expect(await to(REF, f.base)).toBe('checked_out');
    const mine = f.commit(dir, { 'a.txt': 'mine\n' });
    const other = f.commit(f.repo, { 'a.txt': 'other\n' });
    expect(() => f.raw(dir, 'rebase', other)).toThrow();
    expect(await to(REF, mine)).toBe('checked_out');
    f.raw(dir, 'rebase', '--abort');

    // Once the folder is gone, what arrives is what the next folder begins with. Nothing old is committed over it.
    f.raw(dir, 'reset', '-q', '--hard', f.base);
    await git.removeWorktree(f.repo, dir);
    await receive(f.repo, { pack: one(data), ...back(f.base, work) });
    await git.addWorktree(f.repo, dir, TASK, f.base);
    expect(await git.commitAll(dir, 'nothing left', TASK)).toBeNull();
    expect([await git.head(dir), f.read(dir, 'a.txt')]).toEqual([work, 'new\n']);
  });

  it('is refused when the ref has moved, and a second time', async () => {
    f.raw(f.repo, 'branch', TASK, f.base);
    expect(await to(REF)).toBe('moved');
    expect(await to(REF, work)).toBe('moved');
    await receive(f.repo, { pack: one(data), ...back(f.base, work) });
    expect(await to(REF, f.base)).toBe('moved');
  });

  it('notices a ref that somebody moves while the pack is checked', async () => {
    f.raw(f.repo, 'branch', TASK, f.base);
    const other = f.raw(f.repo, 'commit-tree', '-m', 'other', '-p', f.base, 'HEAD^{tree}');
    const { spawn } = f.platform;
    // At the last moment: after all comparisons of our own, when Git is about to lock the ref.
    f.platform.spawn = (exe, args, options) => {
      if (args[0] === 'update-ref') f.raw(f.repo, 'update-ref', REF, other);
      return spawn(exe, args, options);
    };
    const error = await receive(f.repo, { pack: one(data), ...back(f.base, work) }).catch((reason: unknown) => reason);
    expect(transferProblem(error)).toBe('moved');
    expect(f.raw(f.repo, 'rev-parse', REF)).toBe(other);
    expect(() => f.raw(f.repo, 'cat-file', '-e', work)).toThrow();
    expect(readdirSync(path.join(f.repo, '.git/refs/heads/minion'))).toEqual(['t1-work']);
  });
});
