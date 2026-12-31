import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BM25, buildQuery, rankHits, SEARCH_CANDIDATES, searchRow, type RankedHit } from '../search.ts';
import type { FileEntry } from '../types.ts';
import { indexRepo, type Repo } from './helpers.ts';

// Every index run starts a worker and compiles grammars, which takes seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

let db: DatabaseSync | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

/** The table from packages/db, in a real FTS5. */
async function searchable(repo: Repo): Promise<(text: string) => RankedHit[]> {
  const { entries } = await indexRepo(repo);
  db = new DatabaseSync(':memory:');
  db.exec("CREATE VIRTUAL TABLE brain_fts USING fts5(project_id UNINDEXED, path, symbols, headings, tokenize = 'unicode61')");
  const insert = db.prepare('INSERT INTO brain_fts (rowid, project_id, path, symbols, headings) VALUES (?, ?, ?, ?, ?)');
  entries.forEach((entry, i) => {
    const row = searchRow(entry);
    insert.run(i, 'p', row.path, row.symbols, row.headings);
  });
  const select = db.prepare(`SELECT rowid AS id, ${BM25} AS score FROM brain_fts WHERE brain_fts MATCH ? AND project_id = ? ORDER BY score LIMIT ?`);
  return text => {
    const query = buildQuery(text);
    if (!query) return [];
    const rows = select.all(query.match, 'p', SEARCH_CANDIDATES) as { id: number; score: number }[];
    return rankHits(query, rows.map(row => ({ entry: entries[row.id] as FileEntry, bm25: row.score })));
  };
}

const repo: Repo = {
  'src/scheduler.ts': 'export function pickNextTask() {}\nexport class Scheduler {}',
  'src/__tests__/scheduler.test.ts': 'function schedulerFixture() {}\nfunction pickNextTask() {}',
  'src/http/userConfig.ts': 'export const loadUserConfig = () => {}; export class HTTPServer {}',
  'src/other.ts': 'export function unrelated() {}',
  'docs/plan.md': '# How the scheduler picks a task\n# Õhtune töö',
};

describe('search', () => {
  it('finds names by their parts, by beginnings and whole, best file first', async () => {
    const search = await searchable(repo);
    expect(search('scheduler')[0]!.path).toBe('src/scheduler.ts');
    expect(search('pick next task').map(hit => hit.path)).toEqual(['src/scheduler.ts', 'src/__tests__/scheduler.test.ts', 'docs/plan.md']);
    expect(search('loadUserConfig')[0]).toMatchObject({ path: 'src/http/userConfig.ts', symbols: [{ name: 'loadUserConfig', line: 1 }] });
    expect(search('user config')[0]!.path).toBe('src/http/userConfig.ts');
    expect(search('http server')[0]!.symbols[0]!.name).toBe('HTTPServer');
    expect(search('schedul')[0]!.path).toBe('src/scheduler.ts');
    expect(search('src/http/userConfig.ts')[0]!.path).toBe('src/http/userConfig.ts');
    expect(search('scheduler test')[0]!.path).toBe('src/__tests__/scheduler.test.ts');
    expect(search('how does the scheduler pick a task?')[0]!.headings.length + search('scheduler picks')[0]!.symbols.length).toBeGreaterThan(0);
    expect(search('õhtune')[0]!.path).toBe('docs/plan.md');
    expect(search('zebra')).toEqual([]);
  });

  it.each([
    '"', '""', "'; DROP TABLE brain_fts; --", 'scheduler AND', 'NOT scheduler', 'NEAR(scheduler task, 2)', 'path:scheduler', '{path symbols}: x', '^scheduler',
    'sched*', '*', '(', ')', 'a" OR "b', '\0scheduler', '-scheduler', 'scheduler + task', '\ud800', '٣ हिन्दी 日本語', 'a'.repeat(100_000), 'word '.repeat(50_000), '\u0301\u0301',
  ])('treats %j as plain words', async text => {
    const search = await searchable(repo);
    expect(() => search(text)).not.toThrow();
  });

  it('gives operators no meaning', async () => {
    const search = await searchable(repo);
    expect(search('NOT scheduler').map(hit => hit.path)).toEqual(search('scheduler').map(hit => hit.path));
    expect(search('path:unrelated')[0]!.path).toBe('src/other.ts');
  });

  it('has no query without a word, and keeps small words when there is nothing else', () => {
    expect(buildQuery(' -- "" ()')).toBeNull();
    expect(buildQuery('the')!.match).toBe('"the"*');
    expect(buildQuery('where is the loadConfig')).toEqual({ terms: ['loadconfig', 'load', 'config'], match: '"loadconfig"* OR "load"* OR "config"*' });
  });
});
