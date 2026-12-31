import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let folder: string;
beforeEach(() => {
  f = createFixture();
  folder = path.join(f.top, 'plain folder');
  mkdirSync(folder);
});
afterEach(() => f.clean());

const EXCLUDE = ['node_modules/'];

it("lists what a first commit would take, by the folder's own rules, and changes nothing", async () => {
  f.put(folder, { '.gitignore': 'out/\n*.log\n', 'a.txt': 'a', '.env': 'KEY=1', 'x.log': 'x', 'out/y.js': 'y', 'node_modules/m/i.js': 'i', 'web/app.js': 'a', 'web/node_modules/m/i.js': 'i' });
  mkdirSync(path.join(folder, 'other'));
  f.raw(path.join(folder, 'other'), 'init', '-q');
  f.put(folder, { 'other/b.txt': 'b', '../outside/secret.txt': 's' });
  symlinkSync(path.join(f.top, 'outside'), path.join(folder, 'way-out'), 'junction');

  const loose = await f.git().looseFiles(folder, EXCLUDE);
  expect(loose?.files.filter(name => !name.startsWith('way-out')).sort()).toEqual(['.env', '.gitignore', 'a.txt', 'other/', 'web/app.js']);
  expect(loose?.ignored.sort()).toEqual(['out/', 'x.log']);
  expect(loose?.excluded.sort()).toEqual(['node_modules/', 'web/node_modules/']);
  expect(loose?.files.some(name => name.startsWith('way-out/'))).toBe(false);
  expect(existsSync(path.join(folder, '.git'))).toBe(false);
});

it('names a folder that holds nothing but what is left out by what is in it', async () => {
  f.put(folder, { 'tools/node_modules/m/i.js': 'i', '.gitignore': 'out/\n', 'docs/out/a.html': 'a' });
  const loose = await f.git().looseFiles(folder, EXCLUDE);
  expect(loose?.excluded).toEqual(['tools/node_modules/']);
  expect(loose?.ignored).toEqual(['docs/out/']);
});

it('takes a repository for unborn only while it has nothing at all, and keeps to its own rules', async () => {
  f.raw(folder, 'init', '-q');
  f.put(folder, { 'a.txt': 'a', 'mine.txt': 'm' });
  f.put(folder, { '.git/info/exclude': 'mine.txt\n' });
  expect(await f.git().isUnborn(folder)).toBe(true);
  expect((await f.git().looseFiles(folder, []))?.files).toEqual(['a.txt']);

  // A failure leaves the repository, and what was staged.
  f.raw(folder, 'add', 'a.txt');
  await expect(f.git().firstCommit(folder, { files: ['gone.txt'], ignore: [] })).rejects.toThrow('gone.txt');
  expect(f.raw(folder, 'ls-files')).toBe('a.txt');

  await f.git().firstCommit(folder, { files: ['a.txt'], ignore: [] });
  expect(await f.git().isUnborn(folder)).toBe(false);
  // Also on a branch without a commit, when there is another with one.
  f.raw(folder, 'symbolic-ref', 'HEAD', 'refs/heads/other');
  expect(await f.git().isUnborn(folder)).toBe(false);
});

it('commits exactly the files it is given, and leaves the rest out for good', async () => {
  f.put(folder, { '.gitignore': '*.log\r\n', 'a.txt': 'a', '.env': 'KEY=1', 'odd [1].pem': 'k', 'x.log': 'x' });
  await f.git().firstCommit(folder, { files: ['.gitignore', 'a.txt'], ignore: ['/.env', '/odd \\[1\\].pem'] });
  expect(f.raw(folder, 'ls-files').split('\n').sort()).toEqual(['.gitignore', 'a.txt']);
  expect(f.raw(folder, 'status', '--porcelain')).toBe('');
  expect(f.raw(folder, 'log', '--format=%s %an %D')).toBe('First commit MINION HEAD -> main');
  // In the line endings the file has.
  expect(f.read(folder, '.gitignore')).toBe('*.log\r\n\r\n# Kept out of the first commit by MINION\r\n/.env\r\n/odd \\[1\\].pem\r\n');
});

it('makes a repository of an empty folder', async () => {
  await f.git().firstCommit(folder, { files: [], ignore: [] });
  expect(f.raw(folder, 'ls-files')).toBe('');
  expect((await f.git().inspect(folder))?.branches).toEqual(['main']);
  expect(await codeOf(f.git().firstCommit(folder, { files: [], ignore: [] }))).toBe('conflict');
});

it('leaves the folder as it was when the commit fails', async () => {
  f.put(folder, { '.gitignore': '*.log\n', '.env': 'KEY=1' });
  await expect(f.git().firstCommit(folder, { files: ['.gitignore', 'gone.txt'], ignore: ['/.env'] })).rejects.toThrow('gone.txt');
  expect(existsSync(path.join(folder, '.git'))).toBe(false);
  expect(f.read(folder, '.gitignore')).toBe('*.log\n');
});
