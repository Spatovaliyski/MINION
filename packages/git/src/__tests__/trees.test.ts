import { describe, expect, it } from 'vitest';
import { checkTree, nameProblem, treeChecker } from '../trees.ts';

const ID = Buffer.alloc(20, 7);
const entry = (mode: string, name: string) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), ID]);
const check = (...entries: [string, string][]) => () => checkTree('t', Buffer.concat(entries.map(([mode, name]) => entry(mode, name))), 20);

describe('names in a commit', () => {
  it.each(['..', 'a/b', 'a\\b', '..\\..\\evil.txt', 'C:evil', 'file.txt:stream', 'nul', 'NUL.txt', 'con .log', 'COM1', 'lpt9.x', 'dot.', 'space ', 'line\nbreak', ''])('refuses %j', name => {
    expect(nameProblem(name)).not.toBeNull();
  });
  it.each(['.gitignore', 'a.txt', 'Мой файл.md', '日本', 'console.ts', 'nullable', 'com10', 'auxiliary.c', '-rf', 'a b'])('takes %j', name => {
    expect(nameProblem(name)).toBeNull();
  });
});

describe('a tree', () => {
  it('may hold two spellings of a name, unless one is a link', () => {
    expect(check(['100644', 'A'], ['100644', 'a'])).not.toThrow();
    expect(check(['120000', 'A'], ['40000', 'a'])).toThrow(/link/);
    expect(check(['40000', 'caf\u00e9'], ['120000', 'cafe\u0301'])).toThrow(/link/);
    expect(check(['160000', 'lib'], ['40000', 'LIB'])).toThrow(/link/);
  });
  it('is refused with an unknown kind of entry, or cut off', () => {
    expect(check(['100600', 'a'])).toThrow(/unknown kind/);
    expect(() => checkTree('t', entry('100644', 'a').subarray(0, 20), 20)).toThrow(/can't be read/);
  });
  it('is read from pieces of any size', () => {
    const tree = Buffer.concat([entry('100644', 'a'), entry('100644', 'b\\c')]);
    const fine = entry('100644', 'a');
    const answer = (data: Buffer) => Buffer.concat([Buffer.from(`${'a'.repeat(40)} tree ${data.length}\n`), data, Buffer.from('\n')]);
    const feed = (count: number, ...answers: Buffer[]) => {
      const checker = treeChecker(count, 20);
      for (const byte of Buffer.concat(answers)) checker.push(Buffer.from([byte]));
      return checker.missing();
    };
    expect(feed(2, answer(fine), answer(Buffer.alloc(0)))).toBe(0);
    expect(feed(2, answer(fine))).toBe(1);
    expect(() => feed(1, answer(tree))).toThrow(/backslash/);
    expect(() => feed(1, Buffer.from(`${'a'.repeat(40)} missing\n`))).toThrow(/can't be read/);
  });
});
