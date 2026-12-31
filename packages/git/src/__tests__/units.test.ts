import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createSerializer } from '../lock.ts';
import { parseFiles, parseStatus, parseWorktrees } from '../parse.ts';
import { worktreeDir } from '../paths.ts';
import { neutralize, parseConfig, type ScopedEntry } from '../safety.ts';

describe('createSerializer', () => {
  it('runs jobs of one key in order, others at the same time, and goes on after a failure', async () => {
    const serialize = createSerializer();
    const log: string[] = [];
    const job = (name: string, ms: number, fail = false) => async () => {
      log.push(`${name}+`);
      await sleep(ms);
      log.push(`${name}-`);
      if (fail) throw new Error(name);
    };
    const results = await Promise.allSettled([serialize('r', job('a', 60, true)), serialize('r', job('b', 1)), serialize('s', job('c', 1))]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect(log).toEqual(['a+', 'c+', 'c-', 'a-', 'b+', 'b-']);
  });
});

describe('worktreeDir', () => {
  const name = (id: string) => path.basename(worktreeDir('/w', id));

  it('keeps short ids and shortens the others', () => {
    expect(name('t12')).toBe('t12');
    expect(name('0198f6a2-7c1e-7d0a-b0a1-3f2e4d5c6b7a')).toMatch(/^[0-9a-f]{12}$/);
  });
  it('tells ids apart that differ only in case, and avoids names Windows reserves', () => {
    expect(name('Ab').toLowerCase()).not.toBe(name('ab').toLowerCase());
    expect(name('nul')).not.toBe('nul');
    expect(name('-x')).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('parsers', () => {
  it('reads worktrees', () => {
    const text = 'worktree C:/a b\0HEAD 11\0branch refs/heads/x/y\0\0worktree D:/c\0HEAD 22\0detached\0locked away on a trip\0\0worktree E:/d\0bare\0\0';
    expect(parseWorktrees(text)).toEqual([
      { path: 'C:/a b', branch: 'x/y', head: '11', detached: false, bare: false, locked: null },
      { path: 'D:/c', branch: null, head: '22', detached: true, bare: false, locked: 'away on a trip' },
      { path: 'E:/d', branch: null, head: null, detached: false, bare: true, locked: null },
    ]);
  });
  it('reads names with tabs and line breaks', () => {
    expect(parseStatus(' M a\tb\0?? c\nd\0')).toEqual([
      { code: ' M', path: 'a\tb' },
      { code: '??', path: 'c\nd' },
    ]);
    expect(parseFiles(':100644 100644 1 2 R090\0old\0a\tb\0:100644 000000 1 0 D\0gone\0:100644 120000 1 2 T\0link\x001\t2\t\0old\0a\tb\x000\t5\tgone\0-\t-\tlink\0')).toEqual([
      { path: 'a\tb', oldPath: 'old', status: 'R', added: 1, removed: 2 },
      { path: 'gone', oldPath: null, status: 'D', added: 0, removed: 5 },
      { path: 'link', oldPath: null, status: 'M', added: null, removed: null },
    ]);
    expect(parseFiles('')).toEqual([]);
  });
  it('reads configuration', () => {
    expect(parseConfig('system\0core.x\na\nb\0local\0core.bare\0')).toEqual([
      { scope: 'system', key: 'core.x', value: 'a\nb' },
      { scope: 'local', key: 'core.bare', value: 'true' },
    ]);
  });
});

describe('neutralize', () => {
  const entry = (scope: string, key: string, value = 'evil'): ScopedEntry => ({ scope, key, value });
  const result = (...entries: ScopedEntry[]) => Object.fromEntries(neutralize(entries));

  it('leaves the configuration of the owner alone, apart from hooks', () => {
    expect(result(entry('global', 'filter.lfs.clean', 'git-lfs clean'), entry('system', 'credential.helper', 'manager'), entry('global', 'hook.lint.command'))).toEqual({
      'hook.lint.enabled': 'false',
    });
  });
  it("prefers the owner's program over the one of the repository", () => {
    expect(result(entry('global', 'filter.lfs.process', 'git-lfs filter-process'), entry('global', 'filter.lfs.required', 'true'), entry('local', 'filter.lfs.process'))).toEqual({
      'filter.lfs.clean': '',
      'filter.lfs.smudge': '',
      'filter.lfs.process': 'git-lfs filter-process',
      'filter.lfs.required': 'true',
    });
  });
  it('makes an unknown filter fail instead of passing content through', () => {
    expect(result(entry('worktree', 'filter.crypt.clean'))).toMatchObject({ 'filter.crypt.clean': '', 'filter.crypt.required': 'true' });
  });
  it('covers the other keys that start programs', () => {
    const found = result(
      entry('local', 'merge.npm.driver'),
      entry('local', 'branch.main.mergeoptions'),
      entry('local', 'core.sshcommand'),
      entry('local', 'lfs.extension.x.clean'),
      entry('local', 'lfs.customtransfer.x.path'),
      entry('local', 'credential.https://x.y.helper'),
    );
    expect(Object.keys(found).sort()).toEqual(['branch.main.mergeoptions', 'core.sshcommand', 'credential.helper', 'lfs.customtransfer.x.path', 'lfs.extension.x.clean', 'merge.npm.driver']);
    expect(JSON.stringify(found)).not.toContain('evil');
  });
  it("clears the repository's credential helpers and then restores the owner's", () => {
    expect(neutralize([entry('system', 'credential.helper', 'manager'), entry('local', 'credential.helper')])).toEqual([
      ['credential.helper', ''],
      ['credential.helper', 'manager'],
    ]);
  });
});
