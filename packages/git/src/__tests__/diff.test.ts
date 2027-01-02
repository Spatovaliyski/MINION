import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitPort, Sha } from '@orc/contracts';
import { isCursorOf } from '../index.ts';
import { codeOf, createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let git: GitPort;
beforeEach(() => {
  f = createFixture();
  git = f.git();
});
afterEach(() => f.clean());

const lines = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i}\n`).join('');

const allPages = async (port: GitPort, from: Sha, to: Sha) => {
  const pages: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await port.diff(f.repo, from, to, cursor === undefined ? {} : { cursor });
    pages.push(page.patch);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined && pages.length < 500);
  return pages;
};

describe('diff', () => {
  it('describes renames, binary files and other letters', async () => {
    const from = f.commit(f.repo, { 'стар.txt': lines(20, 'строка'), 'gone.txt': 'x\n' });
    renameSync(path.join(f.repo, 'стар.txt'), path.join(f.repo, 'нов.txt'));
    f.put(f.repo, { 'нов.txt': `${lines(20, 'строка')}още\n` });
    rmSync(path.join(f.repo, 'gone.txt'));
    writeFileSync(path.join(f.repo, 'pic.bin'), Buffer.from([0, 1, 2, 255]));
    const to = f.commit(f.repo, {});
    const page = await git.diff(f.repo, from, to);
    expect(page).toMatchObject({ baseSha: from, headSha: to, nextCursor: null });
    expect(page.files).toEqual([
      { path: 'gone.txt', oldPath: null, status: 'D', added: 0, removed: 1 },
      { path: 'pic.bin', oldPath: null, status: 'A', added: null, removed: null },
      { path: 'нов.txt', oldPath: 'стар.txt', status: 'R', added: 1, removed: 0 },
    ]);
    expect(page.patch).toContain('Binary files /dev/null and b/pic.bin differ');
    expect(page.patch).toContain('rename from стар.txt\nrename to нов.txt');
    expect(page.patch).toContain('+още');
    expect(page.patch).not.toContain('-строка');
    expect((await git.diff(f.repo, from, from))).toMatchObject({ files: [], patch: '', nextCursor: null });
  });

  it('gives the complete patch over several pages', async () => {
    const from = f.commit(f.repo, { 'r1.txt': lines(30, 'r1'), 'r2.txt': lines(30, 'r2') });
    mkdirSync(path.join(f.repo, 'moved'));
    for (const name of ['r1.txt', 'r2.txt']) renameSync(path.join(f.repo, name), path.join(f.repo, 'moved', name));
    const files = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`many/f${i}.txt`, lines(3, `f${i}`)]));
    const to = f.commit(f.repo, { ...files, 'big.txt': lines(5000, 'голям'), 'long.txt': '😀'.repeat(4000) });
    const complete = `${f.raw(f.repo, '-c', 'core.quotePath=false', 'diff-tree', '-r', '-p', '-M', from, to)}\n`;

    const pages = await allPages(f.git({ pageChars: 5001 }), from, to);
    expect(pages.join('')).toBe(complete);
    expect(pages.length).toBeGreaterThan(5);
    expect(Math.max(...pages.map(page => page.length))).toBeLessThanOrEqual(5001);
    for (const page of pages) expect(page.isWellFormed()).toBe(true);
    expect((await allPages(git, from, to)).join('')).toBe(complete);
    // A reader with less room asks for smaller pages of the same diff, and can also go on with another size.
    const small = await git.diff(f.repo, from, to, { pageChars: 3000 });
    expect(small.patch).toBe(complete.slice(0, small.patch.length));
    expect(small.patch.length).toBeLessThanOrEqual(3000);
    const next = await git.diff(f.repo, from, to, { cursor: small.nextCursor!, pageChars: 9000 });
    expect(next.patch).toBe(complete.slice(small.patch.length, small.patch.length + next.patch.length));
    expect(next.patch.length).toBeGreaterThan(3000);
  });

  it('shows one file, by its exact name', async () => {
    const to = f.commit(f.repo, { 'x[1].txt': 'yes\n', 'x1.txt': 'no\n' });
    const page = await git.diff(f.repo, f.base, to, { path: 'x[1].txt' });
    expect(page.files).toHaveLength(2);
    expect(page.patch).toContain('+yes');
    expect(page.patch).not.toContain('+no');
    expect(await codeOf(git.diff(f.repo, f.base, to, { path: 'a.txt' }))).toBe('not_found');
  });

  it('refuses a cursor from another diff', async () => {
    const one = f.commit(f.repo, { 'x.txt': lines(500, 'x') });
    const two = f.commit(f.repo, { 'y.txt': 'y' });
    const small = f.git({ pageChars: 1000 });
    const { nextCursor } = await small.diff(f.repo, f.base, one);
    expect(await codeOf(small.diff(f.repo, f.base, two, { cursor: nextCursor! }))).toBe('stale');
    expect(await codeOf(small.diff(f.repo, f.base, one, { cursor: 'x' }))).toBe('invalid');
    expect(await codeOf(small.diff(f.repo, f.base, one, { cursor: nextCursor!.replace(/\.\d+\./, '.99999999.') }))).toBe('invalid');
  });

  it('knows which diff a cursor belongs to', async () => {
    const to = f.commit(f.repo, { 'x.txt': lines(500, 'x') });
    const { nextCursor } = await git.diff(f.repo, f.base, to, { pageChars: 1000 });
    const { nextCursor: ofFile } = await git.diff(f.repo, f.base, to, { pageChars: 1000, path: 'x.txt' });
    expect([isCursorOf(nextCursor!, f.base, to), isCursorOf(nextCursor!, to, f.base), isCursorOf(nextCursor!, f.base, to, 'x.txt')]).toEqual([true, false, false]);
    expect(isCursorOf(ofFile!, f.base, to, 'x.txt')).toBe(true);
  });

  it('names a hidden file and never shows a line of it, whatever it was called or lies in', async () => {
    const port = f.git();
    const from = f.commit(f.repo, { 'key.env': lines(20, 'KEY'), 'plain.txt': 'x\n', 'rest.txt': 'x\n' });
    renameSync(path.join(f.repo, 'key.env'), path.join(f.repo, 'moved.txt'));
    rmSync(path.join(f.repo, 'plain.txt'));
    const to = f.commit(f.repo, { 'moved.txt': `${lines(20, 'KEY')}KEY more\n`, 'plain.txt/b.env': 'KEY new\n', 'rest.txt': 'seen\n' });
    const hides = (name: string) => name.endsWith('.env');
    const all = await port.diff(f.repo, from, to, { hides });
    expect(all.files.map(file => file.path)).toEqual(['moved.txt', 'plain.txt', 'plain.txt/b.env', 'rest.txt']);
    expect(all.patch).toContain('+seen');
    expect(all.patch).not.toContain('KEY');
    for (const name of ['moved.txt', 'plain.txt', 'plain.txt/b.env']) expect(await port.diff(f.repo, from, to, { hides, path: name })).toMatchObject({ patch: '', nextCursor: null });
  });

  it('shows source files that the change itself declares binary', async () => {
    const to = f.commit(f.repo, { '.gitattributes': '*.ts binary\n*.txt -diff\n', 'x.ts': 'evil()\n', 'a.txt': 'quiet\n' });
    const page = await git.diff(f.repo, f.base, to);
    expect(page.patch).toContain('+evil()');
    expect(page.patch).toContain('+quiet');
    expect(page.files.find(file => file.path === 'x.ts')).toMatchObject({ added: 1, removed: 0 });
  });
});
