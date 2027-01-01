import { mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pageOf } from '../page.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture | undefined;
afterEach(() => {
  f?.clean();
  f = undefined;
});

describe('the page of a remote', () => {
  it.each([
    ['https://github.com/me/shop.git', 'GitHub', 'https://github.com/me/shop'],
    ['git@github.com:me/shop.git', 'GitHub', 'https://github.com/me/shop'],
    ['ssh://git@ssh.github.com:443/me/shop.git', 'GitHub', 'https://github.com/me/shop'],
    ['ssh://git@git.example.com:2222/me/shop', 'git.example.com', 'https://git.example.com/me/shop'],
    ['http://localhost:3000/me/shop.git', 'localhost', 'http://localhost:3000/me/shop'],
    ['HTTPS://GitLab.com/group/sub/shop.git/', 'GitLab', 'https://gitlab.com/group/sub/shop'],
  ])('is worked out from %s', (address, name, url) => {
    expect(pageOf(address)).toEqual({ name, address: url.replace(/^https?:\/\//, ''), url });
  });

  it.each([
    'https://me:topsecret@github.com/me/shop.git',
    'https://topsecret@github.com/me/shop.git',
    'https://github.com/me/shop.git?token=topsecret#topsecret',
    'ssh://me:topsecret@github.com/me/shop.git',
    'me:topsecret@github.com:me/shop.git',
  ])('has no sign-in in it: %s', address => {
    const page = pageOf(address);
    expect(JSON.stringify(page)).not.toContain('topsecret');
    if (page) expect(page.url).toBe('https://github.com/me/shop');
  });

  it.each([
    'https://me:top/secret@github.com/me/shop.git',
    'https://me:123/secret@github.com/me/shop.git',
    'git@work-alias:me/shop.git',
    'C:\\remotes\\shop.git',
    '/srv/shop.git',
    '../shop.git',
    'file:///srv/shop.git',
    'ext::sh -c calc',
    'javascript://github.com/%0aalert(1)',
    'ftp://github.com/x',
    '',
  ])('is not there for %s', address => {
    expect(pageOf(address)).toBeNull();
  });

  it('is that of the remote the branch follows, and else of the first one', async () => {
    const { git, raw, repo } = (f = createFixture());
    const place = () => git().pagePlace(repo, 'main');
    expect(await place()).toEqual({ ok: false, problem: 'no_remote' });
    raw(repo, 'remote', 'add', 'backup', repo);
    expect(await place()).toEqual({ ok: false, problem: 'no_address' });
    raw(repo, 'remote', 'add', 'origin', 'git@github.com:me/shop.git');
    expect(await place()).toMatchObject({ ok: true, url: 'https://github.com/me/shop' });
    raw(repo, 'remote', 'add', 'fork', 'https://me:topsecret@gitlab.com/me/fork.git');
    raw(repo, 'config', 'branch.main.remote', 'fork');
    raw(repo, 'config', 'branch.main.merge', 'refs/heads/main');
    expect(await place()).toEqual({ ok: true, name: 'GitLab', address: 'gitlab.com/me/fork', url: 'https://gitlab.com/me/fork' });
  });
});

it('knows a folder of the project from one that is gone, moved away or replaced', async () => {
  const { git: make, raw, repo, base, tree, top } = (f = createFixture());
  const git = make();
  const dir = tree('one & two; $x');
  await git.addWorktree(repo, dir, 'one', base);
  expect([await git.isFolderOf(repo), await git.isFolderOf(repo, dir)]).toEqual([true, true]);
  // The project itself is no worktree, and neither is a folder inside one.
  expect([await git.isFolderOf(repo, repo), await git.isFolderOf(repo, path.join(dir, 'src'))]).toEqual([false, false]);

  const moved = tree('moved');
  renameSync(dir, moved);
  expect(await git.isFolderOf(repo, dir)).toBe(false);
  symlinkSync(moved, dir, 'junction');
  expect(await git.isFolderOf(repo, dir)).toBe(false);
  rmSync(dir, { recursive: true });
  mkdirSync(dir);
  raw(dir, 'init', '-q');
  expect(await git.isFolderOf(repo, dir)).toBe(false);
  expect(await git.isFolderOf(path.join(top, 'nowhere'))).toBe(false);
});
