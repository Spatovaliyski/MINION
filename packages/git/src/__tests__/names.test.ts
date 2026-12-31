import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_SLUG } from '@orc/contracts';
import { commitSubject, taskBranch } from '../index.ts';
import { createFixture, type Fixture } from './fixture.ts';

const branch = (title: string) => taskBranch('t12', title);

describe('taskBranch', () => {
  it.each([
    ['Fix the login page', 'fix-the-login-page'],
    ['  Fix: login/logout (again)…  ', 'fix-login-logout-again'],
    ['Поправи входа', 'поправи-входа'],
    ['ログイン画面を直す', 'ログイン画面を直す'],
    ['लॉगिन ठीक करें', 'लॉगिन-ठीक-करें'],
    ['Cafe\u0301 ＡＢＣ', 'caf\u00e9-abc'],
    ['refs/heads/main..HEAD@{1}.lock', 'refs-heads-main-head-1-lock'],
    ['--upload-pack=calc', 'upload-pack-calc'],
    ['a\u202Etxt\u200B.exe\u3164', 'atxt-exe'],
    // Whole words only, as long as one fits.
    ['Rewrite the synchronisation of accounts and projects', 'rewrite-the-synchronisation-of-accounts'],
    ['x'.repeat(200), 'x'.repeat(40)],
    [`${'x'.repeat(39)}𝒳y`, `${'x'.repeat(39)}xy`.slice(0, 40)],
    [`${'x'.repeat(39)}𠮷𠮷`, 'x'.repeat(39)],
  ])('makes %j into %s', (title, words) => {
    expect(branch(title)).toBe(`${APP_SLUG}/t12-${words}`);
  });

  it.each(['', ' ', '...', '🚀🔥', '\u0301\u0301', '/', '\u200B\u3164'])('has only the id when no word is left of %j', title => {
    expect(branch(title)).toBe(`${APP_SLUG}/t12`);
  });
});

describe('commitSubject', () => {
  const subject = (title: string) => commitSubject('t12', title);

  it('keeps a title in any script as it is', () => {
    for (const title of ['Fix #12: "login" & logout', 'Поправи входа', 'می‌خواهم', 'लॉगिन ठीक करें', 'Ship it 👩‍🚀']) expect(subject(title)).toBe(title);
  });

  it('stays one line without anything that hides or reorders text', () => {
    expect(subject('Fix login\r\n\r\nCo-authored-by: Owner <o@example.com>')).toBe('Fix login Co-authored-by: Owner <o@example.com>');
    expect(subject('a\u2028b\u0085c\td\0e')).toBe('a b c d e');
    expect(subject('\u001b[31mred\u202Eder\u2066\u200B\uFEFF')).toBe('[31mredder');
    expect(subject('half \ud83d')).toBe('half');
  });

  it('cuts a long one visibly, never inside a character', () => {
    expect(subject('x'.repeat(72))).toBe('x'.repeat(72));
    expect(subject('x'.repeat(73))).toBe(`${'x'.repeat(71)}…`);
    expect(subject(`${'x'.repeat(70)}🚀🚀`)).toBe(`${'x'.repeat(70)}…`);
  });

  it('names the task when nothing is left', () => {
    for (const title of ['', ' \n', '\u200B', '\u200D']) expect(subject(title)).toBe('Task t12');
  });
});

describe('with a real Git', () => {
  let f: Fixture;
  beforeAll(() => void (f = createFixture()));
  afterAll(() => f.clean());

  it('works from the title to the history', async () => {
    const git = f.git();
    const titles = ['fixup! Поправи "входа" \\ $(calc) %PATH%', '𠮷'.repeat(60), '# करें\n--amend', '-rf . ～^:?*[', 'nul', '@'];
    for (const [i, title] of titles.entries()) {
      const id = `0198f6a2-7c1e-7d0a-b0a1-3f2e4d5c6b7${i}`;
      const name = taskBranch(id, title);
      await git.addWorktree(f.repo, f.tree(`t${i}`), name, f.base);
      f.put(f.tree(`t${i}`), { 'x.txt': title });
      const sha = await git.commitAll(f.tree(`t${i}`), commitSubject(id, title), name);
      expect(sha).toBe(await git.head(f.repo, name));
      expect(await git.log(f.repo, f.base, sha!, 5)).toEqual([{ sha, subject: commitSubject(id, title) }]);
    }
  });
});
