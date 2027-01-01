import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import type { Sha } from '@orc/contracts';
import { receivedRef, taskRef, transferProblem, type PackOptions, type ReceiveOptions } from '../index.ts';
import type { Fixture } from './fixture.ts';

export const TASK = 'minion/t1-work';
export const REF = taskRef(TASK);
export const BASE_REF = receivedRef('base');

/** `f.repo` is the main. `copy` is what a helper keeps of it. */
export const createTransferBench = async (f: Fixture) => {
  const git = f.git();
  const copy = path.join(f.top, 'helper; data', 'repo');
  await git.makeCopy(copy, f.base);

  const quarantine = (name = 'machine') => path.join(f.top, 'link', name);
  const one = async function* (data: Uint8Array) {
    yield data;
  };
  /** In pieces that fit nothing in particular. */
  const pieces = async function* (data: Uint8Array) {
    for (let at = 0; at < data.length; at += 777) yield data.subarray(at, at + 777);
  };
  const send = async (repo: string, heads: Sha[], have: Sha[] = [], more: Partial<PackOptions> = {}) => {
    const pack = await git.packCommits(repo, { heads, have, quarantine: quarantine('out'), maxBytes: 1024 ** 3, keepFree: 0, ...more });
    try {
      const parts: Uint8Array[] = [];
      for await (const part of pack.read()) parts.push(part);
      return { ...pack, data: Buffer.concat(parts) };
    } finally {
      await pack.remove();
    }
  };
  const receive = (repo: string, options: Partial<ReceiveOptions> & Pick<ReceiveOptions, 'pack' | 'refs' | 'base'>) =>
    git.receiveCommits(repo, { quarantine: quarantine(), keepFree: 0, ...options });
  /** What went wrong, and proves that it left nothing behind. */
  const refused = async (repo: string, options: Parameters<typeof receive>[1]) => {
    const before = everything(repo);
    const error = await receive(repo, options).then(() => null, (reason: unknown) => reason);
    expect(everything(repo)).toEqual(before);
    expect(existsSync(quarantine()) ? readdirSync(quarantine()) : []).toEqual([]);
    return transferProblem(error) ?? error;
  };
  const everything = (repo: string) => ({
    refs: f.raw(repo, 'for-each-ref'),
    files: readdirSync(path.join(repo, '.git'), { recursive: true, encoding: 'utf8' }).sort(),
    objects: f.raw(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)'),
  });

  /** Git with any input and output, for what only a hostile program would make. */
  const plumb = (repo: string, input: string | Buffer, ...args: string[]): Buffer =>
    execFileSync('git', args, { cwd: repo, env: f.platform.minimalEnv(), input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1024 ** 3 });
  const store = (repo: string, type: string, data: string | Buffer): Sha => plumb(repo, data, 'hash-object', '-t', type, '-w', '--literally', '--stdin').toString().trim();
  const tree = (repo: string, entries: [mode: string, name: string, id: string][]): Sha =>
    store(repo, 'tree', Buffer.concat(entries.map(([mode, name, id]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')]))));
  const commitOf = (repo: string, treeId: Sha, parent: Sha): Sha =>
    store(repo, 'commit', `tree ${treeId}\nparent ${parent}\nauthor X <x@example.com> 1700000000 +0000\ncommitter X <x@example.com> 1700000000 +0000\n\nhostile\n`);
  /** Exactly these objects. */
  const packOf = (repo: string, ids: string[]): Buffer => plumb(repo, `${ids.join('\n')}\n`, 'pack-objects', '--stdout', '-q');

  /** The helper has the project and a folder for the task, as before the first turn. */
  const atHelper = async () => {
    const { data } = await send(f.repo, [f.base]);
    await receive(copy, { pack: one(data), refs: [{ ref: BASE_REF, head: f.base, expected: null }], base: null });
    const dir = f.tree('helper');
    await git.addWorktree(copy, dir, TASK, f.base);
    return dir;
  };
  const back = (expected: Sha | null, head: Sha) => ({ refs: [{ ref: REF, head, expected }], base: f.base });

  return { git, copy, quarantine, one, pieces, send, receive, refused, store, tree, commitOf, packOf, plumb, atHelper, back };
};
export type TransferBench = Awaited<ReturnType<typeof createTransferBench>>;
