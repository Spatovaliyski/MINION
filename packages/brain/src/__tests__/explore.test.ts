import { describe, expect, it, vi } from 'vitest';
import { explore, findUsers } from '../explore.ts';
import { estimateTokens, stem } from '../text.ts';
import { indexRepo } from './helpers.ts';

// Every index run starts a worker and compiles grammars, which takes seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

type Files = Record<string, string>;

const repo: Files = {
  'packages/store/package.json': '{"name":"@x/store"}',
  'packages/store/src/index.ts': "export { openStore } from './store.ts';\nexport * from './rows.ts';",
  'packages/store/src/store.ts': `import { rowOf } from './rows.ts';

/** Opens the database and repairs it. */
export const openStore = (path: string) => {
  const repair = () => {
    rowOf(path);
  };
  repair();
  return { repair };
};
`,
  'packages/store/src/rows.ts': 'export function rowOf(text: string) {\n  return text;\n}\n',
  'packages/store/src/__tests__/store.test.ts': "import { openStore } from '../store.ts';\nit('opens', () => {\n  openStore('a');\n});\n",
  'src/app.ts': "import { openStore, rowOf } from '@x/store';\n\nexport function start() {\n  const store = openStore('b');\n  return rowOf(store);\n}\n",
  'docs/guide.md': '# Guide\n\n## Backups of the database\n\nOne each night.\n\n## Other\n\nNothing.\n',
};

const ask = async (query: string, { now = repo, maxTokens }: { now?: Files; maxTokens?: number } = {}) => {
  const { entries } = await indexRepo(repo);
  return explore({ query, entries, read: async path => now[path] ?? null, ...(maxTokens && { maxTokens }) });
};

/** Every numbered line has to be the line with that number. */
const expectRightLines = (text: string, files: Files): void => {
  let path = '';
  for (const line of text.split('\n')) {
    path = /^## (.+)$/.exec(line)?.[1] ?? path;
    const [, number, shown] = /^(\d+)\t(.*)$/.exec(line) ?? [];
    if (number) expect(files[path]!.split(/\r?\n/)[Number(number) - 1]).toBe(shown);
  }
};

describe('who uses a name', () => {
  it('follows it through files that only pass it on', async () => {
    const { entries } = await indexRepo(repo);
    expect(await findUsers(entries, 'openStore')).toEqual([
      { path: 'packages/store/src/store.ts', line: 4, users: [{ path: 'packages/store/src/__tests__/store.test.ts', lines: [3] }, { path: 'src/app.ts', lines: [4] }] },
    ]);
    expect((await findUsers(entries, 'rowOf'))[0]!.users.map(({ path }) => path)).toEqual(['packages/store/src/store.ts', 'src/app.ts']);
  });

  it('finds types that a language knows without an import', async () => {
    const { entries } = await indexRepo({
      'Game/Player.cs': 'namespace Game;\npublic class Player {}',
      'Game/Spawner.cs': 'namespace Game;\npublic class Spawner {\n  Player made;\n}',
      'Other/Player.cs': 'namespace Other;\npublic class Player {}',
      'ui/hud.gd': 'var who: Hero\n',
      'hero.gd': 'class_name Hero\n',
    });
    expect((await findUsers(entries, 'Player', 'Game/Player.cs'))[0]!.users).toEqual([{ path: 'Game/Spawner.cs', lines: [3] }]);
    expect((await findUsers(entries, 'Player', 'Other/Player.cs'))[0]!.users).toEqual([]);
    expect((await findUsers(entries, 'Hero'))[0]!.users).toEqual([{ path: 'ui/hud.gd', lines: [1] }]);
  });
});

describe('explore', () => {
  it('answers a name with its source, its users and its tests', async () => {
    const { text, files, tokens } = await ask('who uses openStore?');
    expect(files).toEqual(['packages/store/src/store.ts']);
    expect(text).toContain('3\t/** Opens the database and repairs it. */\n4\texport const openStore');
    expect(text).toContain("used by src/app.ts:4 in start: const store = openStore('b');");
    expect(text).toContain('tested in packages/store/src/__tests__/store.test.ts:3');
    expect(tokens).toBe(estimateTokens(text));
    expectRightLines(text, repo);
  });

  it('understands plain words, file names and headings', async () => {
    expect((await ask('How is a broken database repaired?')).files[0]).toBe('packages/store/src/store.ts');
    expect((await ask('rows.ts')).files[0]).toBe('packages/store/src/rows.ts');
    const { text } = await ask('backups');
    expect(text).toContain('3\t## Backups of the database');
    expect(text).not.toContain('## Other');
  });

  it('finds the symbol again in a file that the agent has changed', async () => {
    const now = { ...repo, 'packages/store/src/store.ts': `import { rowOf } from './rows.ts';\n// openStore is below\nconst before = openStore;\n\n${repo['packages/store/src/store.ts']!.slice(35).replace('repair();\n', 'repair();\n  repair();\n')}` };
    const { text } = await ask('openStore', { now });
    expect(text).toContain('7\texport const openStore');
    expect(text).toContain('12\t  repair();');
    expect(text).toContain('14\t};');
    expectRightLines(text, now);
  });

  it('takes the same text with other line breaks for the same', async () => {
    const now = Object.fromEntries(Object.entries(repo).map(([path, text]) => [path, text.replaceAll('\n', '\r\n')]));
    const { text } = await ask('openStore', { now });
    expect(text).toContain('used by src/app.ts:4 in start');
    expectRightLines(text, now);
  });

  it('leaves out what is gone', async () => {
    const { text, files } = await ask('openStore', { now: { ...repo, 'packages/store/src/store.ts': 'export const other = 1;\n', 'src/app.ts': 'start();\n' } });
    expect(files).not.toContain('packages/store/src/store.ts');
    expect(text).not.toContain('src/app.ts:');
  });

  it('cuts a long function with a mark that says what is missing', async () => {
    const long: Files = { 'a.ts': `export function work() {\n${Array.from({ length: 800 }, (_, i) => `  step(${i});`).join('\n')}\n  function late() {}\n}\n` };
    const { entries } = await indexRepo(long);
    const { text, tokens } = await explore({ query: 'work', entries, read: async path => long[path]! });
    expect(text).toMatch(/\[CUT HERE: lines \d+ to 803 of work are not shown\. Inside: late 802\]/);
    expect(tokens).toBeLessThanOrEqual(3000);
    expect((await explore({ query: 'work', entries, read: async path => long[path]!, maxTokens: 500 })).tokens).toBeLessThanOrEqual(500);
    expectRightLines(text, long);
  });

  it('says so when nothing fits', async () => {
    const { text, files } = await ask('zebra');
    expect(files).toEqual([]);
    expect(text).toMatch(/^Nothing in the index fits/);
    await expect(ask('')).resolves.toMatchObject({ files: [] });
  });
});

it('compares words by what they share', () => {
  for (const words of ['merge merges merged merging', 'dangerous danger', 'sent sending', 'stopped stops', 'silence silent', 'scheduler schedule', 'queries query', 'approval approve'])
    expect(new Set(words.split(' ').map(stem)).size, words).toBe(1);
  for (const words of ['call cal', 'access acces', 'user us', 'path patch']) expect(new Set(words.split(' ').map(stem)).size, words).toBe(2);
});
