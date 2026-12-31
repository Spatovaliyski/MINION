import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Git } from '../index.ts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: Git;
let dir: string;
beforeEach(async () => {
  f = createFixture();
  git = f.git();
  dir = f.tree('t1');
  f.put(f.repo, { '.gitignore': 'node_modules\n.env*\nsecrets/\n*.local\nключове/\ndata\n' });
  f.raw(f.repo, 'commit', '-q', '-a', '-m', 'rules');
  await git.addWorktree(f.repo, dir, 'orc/t1', await git.head(f.repo));
});
afterEach(() => f.clean());

/** Copies one file and returns why not, or null when it was copied. */
const why = async (file: string) => {
  const { copied, skipped } = await git.copyIgnored(f.repo, dir, [file]);
  expect(copied.length + skipped.length).toBe(1);
  return skipped[0]?.why ?? null;
};

describe('copyIgnored', () => {
  it('copies ignored files with any name, and nothing that a commit would then contain', async () => {
    const files = { '.env': 'KEY=1\r\n', 'packages/api/.env.test': 'x', 'secrets/deep/a b.pem': 'x', 'ключове/тайна 日本.txt': 'x', '[1] (a).local': 'x', '-dash.local': 'x', '#x.local': 'x' };
    f.put(f.repo, files);
    const { copied, skipped } = await git.copyIgnored(f.repo, dir, Object.keys(files));
    expect(skipped).toEqual([]);
    expect(copied.sort()).toEqual(Object.keys(files).sort());
    for (const [name, text] of Object.entries(files)) expect(f.read(dir, name)).toBe(text);
    expect(await git.status(dir)).toEqual({ dirty: [] });
    expect(await git.commitAll(dir, 'x')).toBeNull();
  });
  it('copies bytes, not text, and works for a check worktree', async () => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    writeFileSync(path.join(f.repo, 'data'), bytes);
    await git.addCheckWorktree(f.repo, f.tree('c1'), await git.head(f.repo));
    expect(await git.copyIgnored(f.repo, f.tree('c1'), ['data', 'data'])).toEqual({ copied: ['data'], skipped: [] });
    expect(readFileSync(path.join(f.tree('c1'), 'data')).equals(bytes)).toBe(true);
  });

  it('never overwrites', async () => {
    f.put(f.repo, { '.env': "the owner's" });
    f.put(dir, { '.env': 'changed by the agent' });
    expect(await why('.env')).toMatch(/already there/);
    expect(f.read(dir, '.env')).toBe('changed by the agent');
  });
  it('refuses paths that leave the project or are spelled in a clever way', async () => {
    f.put(f.top, { '.env': 'outside' });
    f.put(f.repo, { '.env': 'x', 'secrets/k': 'x' });
    const absolute = path.join(f.repo, '.env');
    for (const file of ['../.env', 'secrets/../../.env', 'secrets/../.env', './.env', 'secrets//k', '/.env', absolute, absolute.replaceAll('\\', '/'), 'secrets\\k', '..\\.env', 'C:.env', '', '.', 'secrets/', 'x\0y', 'x'.repeat(501), '.git/config', '.GIT/HEAD']) {
      expect(await why(file), file).toMatch(/plain path/);
    }
    // Windows opens the first ones as the same file. Without the check, a rule for everything would let Git's own folder through.
    f.put(f.repo, { '.git/info/exclude': '*' });
    for (const file of ['.ENV', '.env.', '.env ', '.env::$DATA', 'SECRETS/k', 'secrets./k', 'GIT~1/config', '.git./config', '*', '.env*', ':(top).env']) expect(await why(file), file).not.toBeNull();
    expect(existsSync(path.join(dir, 'secrets'))).toBe(false);
    expect(existsSync(path.join(dir, '.env'))).toBe(false);
  });
  it('leaves out what is missing, a folder, tracked or not ignored', async () => {
    f.put(f.repo, { 'secrets/k': 'x', 'plain.txt': 'x', '.env.shared': 'x' });
    f.raw(f.repo, 'add', '-f', '.env.shared');
    expect(await why('.env')).toMatch(/doesn't exist/);
    expect(await why('secrets')).toMatch(/not a file/);
    expect(await why('a.txt')).toMatch(/tracks/);
    expect(await why('.env.shared')).toMatch(/tracks/);
    expect(await why('plain.txt')).toMatch(/doesn't ignore/);
  });
  it("leaves out what the task's branch doesn't ignore", async () => {
    f.put(f.repo, { '.env': 'KEY=1' });
    f.put(dir, { '.gitignore': 'node_modules\n' });
    expect(await why('.env')).toMatch(/end up in a commit/);
    f.put(dir, { '.gitignore': '.env\n' });
    expect(await why('.env')).toBeNull();
  });
  it('follows no link, on either side', async () => {
    const outside = path.join(f.top, 'outside');
    f.put(outside, { 'k': 'theirs' });
    symlinkSync(outside, path.join(f.repo, 'secrets'), 'junction');
    expect(await why('secrets/k')).toMatch(/link/);
    expect(await why('secrets')).toMatch(/link/);

    f.put(f.repo, { 'ключове/new': 'x' });
    symlinkSync(outside, path.join(dir, 'ключове'), 'junction');
    expect(await why('ключове/new')).toMatch(/link/);
    expect(existsSync(path.join(outside, 'new'))).toBe(false);
  });
  it('leaves out large files, one by one and together', async () => {
    mkdirSync(path.join(f.repo, 'secrets'));
    const names = Array.from({ length: 7 }, (_, i) => `secrets/${i}`);
    for (const name of names) writeFileSync(path.join(f.repo, name), '');
    truncateSync(path.join(f.repo, names[0]!), 20 * 1024 * 1024 + 1);
    for (const name of names.slice(1)) truncateSync(path.join(f.repo, name), 20 * 1024 * 1024);
    const { copied, skipped } = await git.copyIgnored(f.repo, dir, names);
    expect(copied).toEqual(names.slice(1, 6));
    expect(skipped.map(({ path: name, why: reason }) => `${name} ${reason}`)).toEqual([expect.stringMatching(/^secrets\/0 .*20 MB/), expect.stringMatching(/^secrets\/6 .*together/)]);
    expect(statSync(path.join(dir, names[1]!)).size).toBe(20 * 1024 * 1024);
  });
  it('takes more files than fit into one command line', async () => {
    const names = Array.from({ length: 120 }, (_, i) => `secrets/${'д'.repeat(200)}${i}`);
    f.put(f.repo, Object.fromEntries(names.map(name => [name, 'x'])));
    expect(await git.copyIgnored(f.repo, dir, names)).toEqual({ copied: names, skipped: [] });
  });
  it("only writes into a worktree of the project, never into the owner's checkout", async () => {
    f.put(f.repo, { '.env': 'x' });
    expect(await codeOf(git.copyIgnored(f.repo, f.repo, ['.env']))).toBe('invalid');
    expect(await codeOf(git.copyIgnored(f.repo, f.tree('none'), ['.env']))).toBe('not_found');
    const other = path.join(f.top, 'other');
    mkdirSync(other);
    f.raw(other, 'init', '-q', '-b', 'main');
    const sha = f.commit(other, { '.gitignore': '.env\n' });
    await git.addWorktree(other, f.tree('o1'), 'orc/o1', sha);
    expect(await codeOf(git.copyIgnored(f.repo, f.tree('o1'), ['.env']))).toBe('invalid');
    expect(existsSync(path.join(f.tree('o1'), '.env'))).toBe(false);
  });
});

describe('copyCandidates', () => {
  it('names files worth copying, .env files first, without what tools generate', async () => {
    f.put(f.repo, {
      '.env': 'x', 'packages/api/.env.test': 'x', 'a.local': 'x', 'secrets/deep/k': 'x', 'ключове/тайна.txt': 'x', 'plain.txt': 'x',
      'node_modules/x/.env': 'x', 'packages/api/node_modules/.env': 'x', 'secrets/Node_Modules/k': 'x', 'secrets/.venv/k': 'x', 'dist/a.local': 'x',
      'secrets/clone/k': 'x', 'secrets/clone/.git/HEAD': 'x',
    });
    f.put(path.join(f.top, 'outside'), { 'k': 'x' });
    symlinkSync(path.join(f.top, 'outside'), path.join(f.repo, 'secrets', 'link'), 'junction');
    writeFileSync(path.join(f.repo, 'huge.local'), '');
    truncateSync(path.join(f.repo, 'huge.local'), 20 * 1024 * 1024 + 1);

    const files = await git.copyCandidates(f.repo);
    expect(files).toEqual(['.env', 'packages/api/.env.test', 'a.local', 'ключове/тайна.txt', 'secrets/deep/k']);
    expect(await git.copyIgnored(f.repo, dir, files)).toEqual({ copied: files, skipped: [] });
  });
  it('stays short and quick with thousands of ignored files', async () => {
    f.put(f.repo, Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`secrets/${i % 60}/${i}`, ''])));
    f.put(f.repo, { 'packages/deep/er/.env': 'x' });
    const files = await git.copyCandidates(f.repo);
    expect(files).toHaveLength(200);
    expect(files[0]).toBe('packages/deep/er/.env');
  });
  it('is empty in a project without ignored files', async () => {
    expect(await git.copyCandidates(f.repo)).toEqual([]);
  });
});
