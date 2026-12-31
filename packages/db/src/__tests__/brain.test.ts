import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { BrainFile, BrainStatus, Store } from '@orc/contracts';
import { codeOf, newProject, NOW, open, seeded, SHA, tempDir } from './fixture.ts';

const file = (path: string, words: Partial<BrainFile['words']> = {}): BrainFile => ({
  path,
  entry: { path, symbols: [{ name: 'x', line: 1 }] },
  words: { path: path.replace(/\W/g, ' '), symbols: '', headings: '', ...words },
});
const save = (store: Store, changed: BrainFile[], removed: string[] = [], projectId = 'p1'): void =>
  store.tx(w => w.saveBrainFiles(projectId, { changed, removed }));
const find = (store: Store, match: string, projectId = 'p1', limit = 10): string[] => store.read.searchBrain(projectId, match, limit).map(hit => hit.path);

describe('brain status', () => {
  it('is "never" until one was saved', () => {
    const store = seeded();
    const status: BrainStatus = { state: 'ready', sha: SHA, indexedAt: NOW, error: null, problems: ['x'] };
    expect(store.read.brainStatus('p1')).toEqual({ state: 'never', sha: null, indexedAt: null, error: null, problems: [] });
    store.tx(w => w.saveBrainStatus('p1', { ...status, state: 'indexing' }));
    store.tx(w => w.saveBrainStatus('p1', status));
    expect(store.read.brainStatus('p1')).toEqual(status);
    expect(store.read.snapshot('p1', NOW)?.brain).toEqual(status);
    expect(codeOf(() => store.tx(w => w.saveBrainStatus('nope', status)))).toBe('not_found');
  });
});

describe('brain files', () => {
  it('returns each entry as it was given, by path', () => {
    const store = seeded();
    save(store, [file('b.ts'), file('a.ts'), { ...file('c.ts'), entry: undefined }]);
    expect(store.read.brainEntries('p1')).toEqual([
      { path: 'a.ts', entry: file('a.ts').entry },
      { path: 'b.ts', entry: file('b.ts').entry },
      { path: 'c.ts', entry: null },
    ]);
    expect(codeOf(() => save(store, [file('a.ts')], [], 'nope'))).toBe('not_found');
  });

  it('forgets the old words of a file that changed or is gone', () => {
    const store = seeded();
    save(store, [file('a.ts', { symbols: 'before' }), file('b.ts', { symbols: 'before' })]);
    save(store, [file('a.ts', { symbols: 'after' })], ['b.ts', 'never-there.ts']);
    expect(find(store, 'before')).toEqual([]);
    expect(find(store, 'after')).toEqual(['a.ts']);
    expect(store.read.brainEntries('p1').map(entry => entry.path)).toEqual(['a.ts']);
    // Named twice: what the file contains now counts.
    save(store, [file('a.ts', { symbols: 'again' })], ['a.ts']);
    expect(find(store, 'again')).toEqual(['a.ts']);
  });

  it('puts symbols before paths and paths before headings, and never crosses projects', () => {
    const store = seeded();
    store.tx(w => w.createProject(newProject('p2')));
    save(store, [
      file('h.md', { path: 'one', headings: 'scheduler' }),
      file('p.ts', { path: 'scheduler one' }),
      file('s.ts', { path: 'one', symbols: 'scheduler' }),
      ...Array.from({ length: 20 }, (_, i) => file(`x${i}.ts`, { symbols: 'other' })),
    ]);
    save(store, [file('foreign.ts', { symbols: 'scheduler' })], [], 'p2');
    expect(find(store, '"sched"*')).toEqual(['s.ts', 'p.ts', 'h.md']);
    expect(find(store, '"sched"*', 'p1', 1)).toEqual(['s.ts']);
    expect(find(store, 'scheduler', 'p2')).toEqual(['foreign.ts']);
    const scores = store.read.searchBrain('p1', 'scheduler', 10).map(hit => hit.score);
    expect(scores).toEqual([...scores].sort((a, b) => a - b));
    expect(store.read.searchBrain('p1', 'scheduler', 1)[0]?.entry).toEqual(file('s.ts').entry);
  });

  it('leaves no row of a removed project behind, also when an index run ends after the removal', () => {
    const path = join(tempDir(), 'test.db');
    const store = open(path);
    store.tx(w => {
      w.createProject(newProject('p1'));
      w.createProject(newProject('p2'));
      w.saveBrainStatus('p1', { state: 'ready', sha: SHA, indexedAt: NOW, error: null, problems: [] });
    });
    save(store, [file('a.ts', { symbols: 'gone' }), file('b.ts')]);
    save(store, [file('kept.ts', { symbols: 'kept' })], [], 'p2');
    store.tx(w => w.archiveProject('p1', NOW));
    expect(codeOf(() => save(store, [file('late.ts')]))).toBe('not_found');
    expect(store.read.brainStatus('p1').state).toBe('never');
    expect(store.read.brainEntries('p1')).toEqual([]);
    expect(find(store, 'gone')).toEqual([]);
    expect(find(store, 'kept', 'p2')).toEqual(['kept.ts']);
    const db = new Database(path, { readonly: true });
    try {
      expect(db.prepare('SELECT path FROM brain_fts').pluck().all()).toEqual(['kept ts']);
    } finally {
      db.close();
    }
  });

  it('stores 5,000 files in well under two seconds, and stays consistent when they are saved again', () => {
    const store = seeded();
    // About the size of real source files: 30 names, an entry of 2 kB.
    const names = (i: number) => Array.from({ length: 30 }, (_, n) => `loadThing${(i * 31 + n) % 9973} load thing${n}`).join('\n');
    const files = Array.from({ length: 5000 }, (_, i): BrainFile => ({
      path: `packages/part${i % 40}/src/file${i}.ts`,
      entry: { symbols: Array.from({ length: 30 }, (_, n) => ({ name: `loadThing${n}`, kind: 'function', line: n })), hash: SHA },
      words: { path: `packages part${i % 40} src file${i} ts`, symbols: names(i), headings: '' },
    }));
    const time = (run: () => void): number => {
      // Its own processor time, so that a busy computer can't fail this.
      const start = process.cpuUsage();
      run();
      const { user, system } = process.cpuUsage(start);
      return (user + system) / 1000;
    };
    expect(time(() => save(store, files))).toBeLessThan(2000);
    expect(time(() => save(store, files))).toBeLessThan(2000);
    expect(store.read.brainEntries('p1')).toHaveLength(5000);
    expect(find(store, '"thing"*', 'p1', 6000)).toHaveLength(5000);
    expect(time(() => store.tx(w => w.archiveProject('p1', NOW)))).toBeLessThan(2000);
  });
});
