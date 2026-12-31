import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
afterEach(() => f.clean());

const HOOKS = ['pre-commit', 'commit-msg', 'prepare-commit-msg', 'post-commit', 'post-checkout', 'pre-merge-commit', 'post-merge', 'post-index-change', 'reference-transaction', 'pre-auto-gc'];

const setTraps = () => {
  const { repo, raw, trap } = f;
  for (const hook of HOOKS) {
    writeFileSync(path.join(repo, '.git/hooks', hook), `#!/bin/sh\n${trap(`hook-${hook}`)} </dev/null\n`, { mode: 0o755 });
    raw(repo, 'config', '--add', 'hook.friendly.event', hook);
  }
  raw(repo, 'config', 'hook.friendly.command', `${trap('config-hook')} </dev/null`);
  raw(repo, 'config', 'core.fsmonitor', trap('fsmonitor'));
  raw(repo, 'config', 'diff.external', trap('external-diff'));
  raw(repo, 'config', 'diff.evil.command', trap('diff-command'));
  raw(repo, 'config', 'diff.evil.textconv', trap('textconv'));
  raw(repo, 'config', 'merge.evil.driver', trap('merge-driver'));
  raw(repo, 'config', 'gpg.program', trap('gpg').replaceAll('"', ''));
  raw(repo, 'config', 'commit.gpgSign', 'true');
  raw(repo, 'config', 'log.showSignature', 'true');
  raw(repo, 'config', 'gc.auto', '1');
  raw(repo, 'config', 'branch.orc/t1.mergeOptions', '--no-commit -Xours');
  f.ran();
};

describe('a repository that tries to start programs', () => {
  it('does start them with plain Git, so these traps work', async () => {
    f = createFixture();
    setTraps();
    f.raw(f.repo, 'status');
    // What the trap prints is no signature, so the commit fails after all of them ran.
    expect(() => f.commit(f.repo, { 'proof.txt': 'x' })).toThrow();
    expect(f.ran()).toEqual(expect.arrayContaining(['config-hook', 'fsmonitor', 'gpg', 'hook-pre-commit']));
  });

  it('starts none of them when used through this package', async () => {
    f = createFixture();
    const { repo, raw } = f;
    const git = f.git();
    const dir = f.tree('t1');
    const start = f.commit(repo, { '.gitattributes': '*.txt merge=evil diff=evil\n', 'm.txt': lines(9) });
    setTraps();

    await git.inspect(repo);
    await git.addWorktree(repo, dir, 'orc/t1', start);
    f.put(dir, { 'm.txt': `ours\n${lines(9)}` });
    expect(await git.commitAll(dir, 'work')).not.toBeNull();
    raw(repo, '-c', 'core.hooksPath=/dev/null', '-c', 'hook.friendly.enabled=false', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', 'switch', '-q', 'main');
    f.put(repo, { 'm.txt': `${lines(9)}theirs\n` });
    raw(repo, '-c', 'core.hooksPath=/dev/null', '-c', 'hook.friendly.enabled=false', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', 'commit', '-qam', 'theirs');
    f.ran();
    const base = await git.head(repo);
    const merged = await git.mergeBaseInto(dir, base);
    if (!merged.ok) throw new Error('should merge');
    expect(f.read(dir, 'm.txt')).toBe(`ours\n${lines(9)}theirs\n`);
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect((await git.diff(repo, base, merged.sha)).patch).toContain('+ours');
    await git.log(repo, start, merged.sha, 5);
    expect(await git.fastForward(repo, 'main', base, merged.sha)).toEqual({ ok: true });
    expect(await git.status(repo)).toEqual({ dirty: [] });
    expect(await git.removeWorktree(repo, dir)).toEqual({ removed: true, dirty: false });
    expect(f.ran()).toEqual([]);
  });

  it('refuses its filters only for files that need them', async () => {
    f = createFixture();
    const git = f.git();
    const dir = f.tree('t1');
    f.commit(f.repo, { '.gitattributes': '*.secret filter=crypt\n' });
    f.raw(f.repo, 'config', 'filter.crypt.clean', f.trap('clean'));
    f.raw(f.repo, 'config', 'filter.crypt.smudge', f.trap('smudge'));
    f.ran();
    await git.addWorktree(f.repo, dir, 'orc/t1', await git.head(f.repo));
    f.put(dir, { 'open.txt': 'x' });
    expect(await git.commitAll(dir, 'fine')).not.toBeNull();
    f.put(dir, { 'my.secret': 'plain text' });
    expect(await codeOf(git.commitAll(dir, 'would leak'))).toBe('rule_broken');
    expect(f.ran()).toEqual([]);
  });

  it("runs the owner's own filters", async () => {
    f = createFixture('[filter "up"]\n\tclean = tr a-z A-Z\n\tsmudge = tr A-Z a-z\n\trequired = true\n');
    const git = f.git();
    const dir = f.tree('t1');
    const base = f.commit(f.repo, { '.gitattributes': '*.up filter=up\n', 'x.up': 'text' });
    await git.addWorktree(f.repo, dir, 'orc/t1', base);
    expect(f.read(dir, 'x.up')).toBe('text');
    expect(await git.readFileAt(f.repo, base, 'x.up')).toBe('TEXT');
    expect(await git.status(dir)).toEqual({ dirty: [] });
  });

  it('does not look into a repository inside the worktree with its configuration', async () => {
    f = createFixture();
    const git = f.git();
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    const inner = path.join(dir, 'inner');
    f.put(dir, { 'inner/x.txt': 'x', 'inner/.gitattributes': '*.txt filter=inner\n' });
    f.raw(inner, 'init', '-q');
    f.commit(inner, {});
    f.raw(dir, 'update-index', '--add', 'inner');
    const sha = await git.commitAll(dir, 'pointer');
    f.raw(inner, 'config', 'filter.inner.clean', f.trap('inner'));
    f.put(dir, { 'inner/x.txt': 'y', 'a.txt': 'changed\n' });
    f.raw(inner, 'status');
    expect(f.ran()).toEqual(['inner']);

    await git.status(dir);
    await git.commitAll(dir, 'more');
    const base = await git.head(dir);
    await git.addWorktree(f.repo, f.tree('t2'), 'orc/t2', sha!);
    f.put(f.tree('t2'), { 'two.txt': '2' });
    await git.commitAll(f.tree('t2'), 'two');
    await git.mergeBaseInto(dir, await git.head(f.tree('t2')));
    await git.fastForward(f.repo, 'orc/t1', await git.head(dir), await git.head(dir));
    await git.diff(f.repo, base, await git.head(dir));
    await git.removeWorktree(f.repo, dir);
    expect(f.ran()).toEqual([]);
  });

  it('reports a conflict that the repository wants to hide', async () => {
    f = createFixture();
    const git = f.git();
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    f.raw(f.repo, 'config', 'branch.orc/t1.mergeOptions', '-Xours');
    f.put(dir, { 'a.txt': 'ours\n' });
    await git.commitAll(dir, 'work');
    const base = f.commit(f.repo, { 'a.txt': 'theirs\n' });
    expect(await git.mergeBaseInto(dir, base)).toEqual({ ok: false, conflicts: ['a.txt'] });
  });

  it('ignores replacements of commits and conditional includes for new worktrees', async () => {
    f = createFixture();
    const git = f.git();
    const real = f.commit(f.repo, { 'a.txt': 'real\n' });
    const fake = f.commit(f.repo, { 'a.txt': 'fake\n' });
    f.raw(f.repo, 'replace', real, fake);
    expect(f.raw(f.repo, 'show', `${real}:a.txt`)).toBe('fake');
    expect(await git.readFileAt(f.repo, real, 'a.txt')).toBe('real\n');
    f.raw(f.repo, 'config', 'includeIf.gitdir:**/worktrees/**.path', 'evil');
    expect(await codeOf(git.addWorktree(f.repo, f.tree('t1'), 'orc/t1', f.base))).toBe('rule_broken');
    expect(existsSync(f.tree('t1'))).toBe(false);
  });
});

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`).join('');

describe("the owner's line endings", () => {
  it('shows no changes and keeps the style of the checkout', async () => {
    f = createFixture('[core]\n\tautocrlf = true\n');
    f.raw(f.repo, 'config', 'core.safecrlf', 'true');
    const git = f.git();
    const dir = f.tree('t1');
    await git.addWorktree(f.repo, dir, 'orc/t1', f.base);
    expect(f.read(dir, 'a.txt')).toBe('one\r\ntwo\r\nthree\r\n');
    f.put(dir, { 'a.txt': 'one\ntwo\r\nthree\n', 'lf.txt': 'x\ny\r\n' });
    const sha = (await git.commitAll(dir, 'mixed'))!;
    expect((await git.diff(f.repo, f.base, sha)).files.map(file => file.path)).toEqual(['lf.txt']);
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect(await git.fastForward(f.repo, 'main', f.base, sha)).toEqual({ ok: true });
    expect(f.read(f.repo, 'lf.txt')).toBe('x\r\ny\r\n');
    expect(await git.status(f.repo)).toEqual({ dirty: [] });
  });
});
