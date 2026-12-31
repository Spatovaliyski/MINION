import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Managed, Platform } from '@orc/contracts';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createCommittedFiles } from '../index.ts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
beforeEach(() => {
  f = createFixture();
});
afterEach(() => f.clean());

const text = (bytes: Uint8Array | null) => bytes && Buffer.from(bytes).toString();
const files = (platform: Platform = f.platform, silenceMs?: number) => createCommittedFiles({ platform, ...(silenceMs ? { silenceMs } : {}) });

it('lists the files of a commit, whatever the working folder looks like', async () => {
  const sha = f.commit(f.repo, { 'Übung/日本 x.md': '# Hi\n' });
  f.put(f.repo, { 'a.txt': 'changed', 'new.txt': 'not committed' });
  const list = await files().list(f.repo, sha);
  expect(list.map(file => file.path).sort()).toEqual(['.gitignore', 'a.txt', 'src/b.txt', 'Übung/日本 x.md'].sort());
  expect(list.find(file => file.path === 'a.txt')).toEqual({ path: 'a.txt', blob: f.raw(f.repo, 'rev-parse', `${sha}:a.txt`), size: 14 });
});

it('leaves out links and submodules', async () => {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: f.repo, input: 'C:/Users/me/.ssh/id_rsa', encoding: 'utf8' }).trim();
  f.raw(f.repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},notes.md`);
  f.raw(f.repo, 'update-index', '--add', '--cacheinfo', `160000,${f.base},inner`);
  f.raw(f.repo, 'commit', '-q', '-m', 'links');
  const list = await files().list(f.repo, f.raw(f.repo, 'rev-parse', 'HEAD'));
  expect(list.map(file => file.path)).toEqual(['.gitignore', 'a.txt', 'src/b.txt']);
});

it('reads many files at once, in any size, byte for byte', async () => {
  const large = Buffer.alloc(300_000, 'x\n\0é');
  writeFileSync(path.join(f.repo, 'large.bin'), large);
  const sha = f.commit(f.repo, { 'empty.txt': '', 'line.txt': '\n', 'fake.txt': `${'0'.repeat(40)} missing\n` });
  const list = await files().list(f.repo, sha);
  const blob = (name: string) => list.find(file => file.path === name)!.blob;
  const reader = await files().open(f.repo);
  const [all, start, empty, line, fake, none, again] = await Promise.all([
    reader.read(blob('large.bin'), 1_000_000),
    reader.read(blob('large.bin'), 10),
    reader.read(blob('empty.txt'), 10),
    reader.read(blob('line.txt'), 10),
    reader.read(blob('fake.txt'), 100),
    reader.read('1'.repeat(40), 10),
    reader.read(blob('a.txt'), 14),
  ]);
  expect(Buffer.compare(all!, large)).toBe(0);
  expect(Buffer.compare(start!, large.subarray(0, 11))).toBe(0);
  expect(empty).toHaveLength(0);
  expect(text(line)).toBe('\n');
  expect(text(fake)).toBe(`${'0'.repeat(40)} missing\n`);
  expect(none).toBeNull();
  expect(text(again)).toBe('one\ntwo\nthree\n');
  await reader.close();
  expect(await codeOf(reader.read(blob('a.txt'), 10))).toBe('unavailable');
});

it('refuses anything that is not an object id', async () => {
  const reader = await files().open(f.repo);
  expect(await codeOf(reader.read('HEAD:a.txt', 10))).toBe('invalid');
  await reader.close();
  expect(await codeOf(files().list(f.repo, '--help'))).toBe('invalid');
});

it('fails every waiting read when Git ends or says nothing', async () => {
  let program!: Managed;
  const watched: Platform = { ...f.platform, spawn: (...args) => (program = f.platform.spawn(...args)) };
  const reader = await files(watched).open(f.repo);
  await program.kill();
  expect(await codeOf(reader.read(f.base, 10))).toBe('unavailable');
  await reader.close();

  const silent: Platform = { ...f.platform, spawn: (_exe, _args, options) => f.platform.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options) };
  const stuck = await files(silent, 200).open(f.repo);
  expect(await Promise.all([codeOf(stuck.read(f.base, 10)), codeOf(stuck.read(f.base, 10))])).toEqual(['unavailable', 'unavailable']);
  await stuck.close();
});

it('names what a branch changed, without what it merged from the base branch', async () => {
  f.raw(f.repo, 'checkout', '-q', '-b', 'task');
  f.raw(f.repo, 'mv', 'a.txt', 'renamed.txt');
  f.raw(f.repo, 'commit', '-q', '-m', 'rename');
  f.raw(f.repo, 'checkout', '-q', 'main');
  const base = f.commit(f.repo, { 'other.txt': 'by another task' });
  f.raw(f.repo, 'checkout', '-q', 'task');
  f.raw(f.repo, 'merge', '-q', '--no-edit', 'main');
  const head = f.raw(f.repo, 'rev-parse', 'HEAD');
  expect(await files().changed(f.repo, base, head)).toEqual(['a.txt', 'renamed.txt']);
  expect(await files().changed(f.repo, base, '1'.repeat(40))).toBeNull();
  f.raw(f.repo, 'checkout', '-q', '--orphan', 'alone');
  expect(await files().changed(f.repo, base, f.commit(f.repo, { 'z.txt': 'z' }))).toBeNull();
});
