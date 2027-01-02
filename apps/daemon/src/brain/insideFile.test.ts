import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readInside } from './insideFile.ts';

let top: string;
let folder: string;
const put = (name: string, text: string) => {
  mkdirSync(path.dirname(path.join(top, name)), { recursive: true });
  writeFileSync(path.join(top, name), text);
};
const read = async (name: string, max = 1_000) => (await readInside(folder, name, max))?.toString() ?? null;

beforeAll(() => {
  top = mkdtempSync(path.join(tmpdir(), 'orc-inside-'));
  folder = path.join(top, 'work');
  for (const name of ['work/a.ts', 'work/src/b.ts', 'work/.env', 'work/.ssh/config', 'work/.git/config', 'outside/c.ts', 'c.ts', 'work-2/c.ts']) put(name, name);
  // Junctions need no rights on Windows, and lead to folders only.
  for (const [name, target] of [['out', 'outside'], ['beside', 'work-2'], ['keys', 'work/.ssh'], ['data', 'work/.git'], ['inner', 'work/src']] as const) symlinkSync(path.join(top, target), path.join(folder, name), 'junction');
  symlinkSync(folder, path.join(top, 'link'), 'junction');
});
afterAll(() => rmSync(top, { recursive: true, force: true }));

it('reads files of the folder, also through a link that stays inside, and no more than asked for', async () => {
  expect([await read('a.ts'), await read('src/b.ts'), await read('inner/b.ts')]).toEqual(['work/a.ts', 'work/src/b.ts', 'work/src/b.ts']);
  expect(await read('a.ts', 3)).toBe('work');
});

it.each(['../c.ts', 'src/../../c.ts', './a.ts', '/a.ts', 'src//b.ts', '..\\c.ts', 'src\\b.ts', 'a.ts:stream', 'a.ts::$DATA', '', '.', 'src', 'none.ts', 'out/c.ts', 'beside/c.ts', '.env', '.ENV', '.ssh/config', 'keys/config', '.git/config', 'data/config', '.env.', '.env '])(
  'reads nothing for %j',
  async name => expect(await read(name)).toBeNull(),
);

it('reads nothing when a link has taken the place of the folder', async () => {
  expect(await readInside(path.join(top, 'link'), 'a.ts', 1_000)).toBeNull();
});
