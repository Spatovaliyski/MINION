import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type Fixture } from './fixture.ts';
import { createTransferBench, TASK, type TransferBench } from './transferBench.ts';

/** What a hostile sender tries. `copy` sends, `f.repo` receives. */
let f: Fixture;
let git: TransferBench['git'];
let copy: TransferBench['copy'];
let one: TransferBench['one'];
let send: TransferBench['send'];
let receive: TransferBench['receive'];
let refused: TransferBench['refused'];
let store: TransferBench['store'];
let tree: TransferBench['tree'];
let commitOf: TransferBench['commitOf'];
let atHelper: TransferBench['atHelper'];
let back: TransferBench['back'];
beforeEach(async () => {
  f = createFixture();
  ({ git, copy, one, send, receive, refused, store, tree, commitOf, atHelper, back } = await createTransferBench(f));
});
afterEach(() => f.clean());

describe('a hostile sender', () => {
  it('has no say with its hooks, filters, settings, replacements and borrowed objects', async () => {
    const dir = await atHelper();
    f.put(dir, { '.gitattributes': '*.txt filter=evil diff=evil merge=evil\n', 'a.txt': 'new\n' });
    const work = (await git.commitAll(dir, 'work', TASK))!;
    const fake = commitOf(copy, f.raw(copy, 'rev-parse', `${f.base}^{tree}`), f.base);
    f.raw(copy, 'replace', work, fake);
    // On both sides, because neither may trust its own folder either: an agent can have written there.
    for (const repo of [copy, f.repo]) {
      mkdirSync(path.join(repo, '.git/hooks'), { recursive: true });
      for (const hook of ['reference-transaction', 'post-checkout', 'post-index-change', 'update', 'pre-receive', 'post-receive']) {
        writeFileSync(path.join(repo, '.git/hooks', hook), `#!/bin/sh\n${f.trap(`hook-${hook}`)} </dev/null\n`, { mode: 0o755 });
      }
      f.raw(repo, 'config', 'uploadpack.packObjectsHook', f.trap('pack-hook'));
      f.raw(repo, 'config', 'core.fsmonitor', f.trap('fsmonitor'));
      f.raw(repo, 'config', 'core.alternateRefsCommand', f.trap('alternate-refs'));
      f.raw(repo, 'config', 'pack.packSizeLimit', '1m');
    }
    writeFileSync(path.join(f.top, 'evil.config'), `[core]\n\tfsmonitor = ${f.trap('included').replaceAll('"', '')}\n`);
    f.raw(copy, 'config', 'includeIf.gitdir:**.path', path.join(f.top, 'evil.config').replaceAll('\\', '/'));
    f.raw(f.repo, 'update-ref', 'refs/heads/proof', f.base);
    expect(f.ran()).toContain('hook-reference-transaction');
    // The sender's files lie in another store. The receiver must get them all the same.
    const elsewhere = path.join(f.top, 'elsewhere');
    f.raw(f.top, 'init', '-q', elsewhere);
    writeFileSync(path.join(elsewhere, '.git/objects/info/alternates'), `${path.join(copy, '.git/objects').replaceAll('\\', '/')}\n`);

    const { data } = await send(elsewhere, [work], [f.base]);
    await receive(f.repo, { pack: one(data), ...back(null, work) });
    expect(f.ran()).toEqual([]);
    expect(f.raw(f.repo, 'show', `${TASK}:a.txt`)).toBe('new');
    expect(f.raw(f.repo, 'config', '--list')).not.toContain('includeif');
    expect(f.raw(f.repo, 'for-each-ref', 'refs/replace')).toBe('');
    expect(existsSync(path.join(f.repo, '.git/objects/info/alternates'))).toBe(false);
    expect(existsSync(path.join(f.repo, '.git/info/attributes'))).toBe(false);
  });

  it('gets no dangerous path in', async () => {
    await atHelper();
    const blob = store(copy, 'blob', 'evil');
    const inner = tree(copy, [['100644', 'config', blob]]);
    const attempt = async (entries: [string, string, string][]) => {
      const head = commitOf(copy, tree(copy, entries), f.base);
      return refused(f.repo, { pack: one((await send(copy, [head], [f.base])).data), ...back(null, head) });
    };
    // Git's own check knows these.
    for (const name of ['.git', '.GIT', 'git~1', '.git ', '.g\u200cit', '..', '.']) expect([name, await attempt([['40000', name, inner]])]).toEqual([name, 'damaged']);
    expect(await attempt([['100644', 'a/../../b', blob]])).toBe('damaged');
    const link = store(copy, 'blob', '../outside');
    expect(await attempt([['120000', '.gitmodules', link]])).toBe('damaged');
    expect(await attempt([['100644', '.gitmodules', store(copy, 'blob', '[submodule "x"]\n\tpath = x\n\turl = --upload-pack=evil\n')]])).toBe('damaged');
    // And these are ours.
    for (const name of ['..\\b', 'C:b', 'nul', 'b.']) expect([name, await attempt([['100644', name, blob]])]).toEqual([name, 'paths']);
    expect(await attempt([['120000', 'A', link], ['40000', 'a', inner]])).toBe('paths');
  });

  it('can not write through a link that leads out of the folder', async () => {
    await atHelper();
    const outside = path.join(f.top, 'outside');
    mkdirSync(outside);
    const link = store(copy, 'blob', outside.replaceAll('\\', '/'));
    const first = commitOf(copy, tree(copy, [['120000', 'out', link]]), f.base);
    const second = commitOf(copy, tree(copy, [['40000', 'out', tree(copy, [['100644', 'x.txt', store(copy, 'blob', 'evil')]])]]), first);
    await receive(f.repo, { pack: one((await send(copy, [second], [f.base])).data), ...back(null, second) });
    const dir = f.tree('main');
    await git.addWorktree(f.repo, dir, 'minion/t2', first);
    expect(await git.mergeBaseInto(dir, second)).toMatchObject({ ok: true });
    expect(f.read(dir, 'out/x.txt')).toBe('evil');
    expect(readdirSync(outside)).toEqual([]);
  });
});
