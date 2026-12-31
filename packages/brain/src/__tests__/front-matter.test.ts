import { describe, expect, it } from 'vitest';
import { readFields } from '../front-matter.ts';
import { readSkill } from '../skill-file.ts';

describe('readFields', () => {
  it('reads texts, quotes, blocks and lists', () => {
    const fields = readFields(
      [
        'name: painted-icons', 'description: Use this: for "icons", and more', '  on a second line', 'Title: "a \\"b\\""', "single: 'it''s'",
        'folded: >-', '  one', '  two', '# a comment', 'globs: [src/{a,b}/**, "x y"]', 'paths:', '  - src/a', '  - "src/b"', 'metadata:', '  version: 1', 'empty:', '__proto__: x', 'constructor: y',
      ].join('\n'),
    );
    expect(Object.getPrototypeOf(fields)).toBeNull();
    delete fields['__proto__'];
    expect({ ...fields }).toEqual({
      name: 'painted-icons', description: 'Use this: for "icons", and more on a second line', title: 'a "b"', single: "it's", folded: 'one two',
      globs: ['src/{a,b}/**', 'x y'], paths: ['src/a', 'src/b'], metadata: 'version: 1', empty: '', constructor: 'y',
    });
  });

  it('takes no time for text that keeps a YAML parser busy for minutes', () => {
    const started = performance.now();
    for (const text of ['? ', '- ', 'a: ', '{a: ', '[', '&a ', '"', '{,']) readFields(text.repeat(10_000));
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('readSkill', () => {
  it('falls back to the folder name and names what is missing', () => {
    expect(readSkill('skills/icons/SKILL.md', ['---', 'title: x', '---', 'See ./src/a/b.ts, src/ui/. and https://x.org/y/z or and/or.'])).toEqual({
      name: 'icons', description: '', globs: [], features: [], mentions: ['src/a/b.ts', 'src/ui', 'and/or'], problems: ['No description'],
    });
  });

  it('names a rule after its file, and says when it names no paths', () => {
    const rule = ['---', 'description: How checks run', 'paths:', '  - packages/gates/**', '---', '# Gates'];
    expect(readSkill('.ai/rules/checks.md', rule)).toMatchObject({ name: 'checks', description: 'How checks run', globs: ['packages/gates/**'], problems: [] });
    // As the harness skill writes it: nested, which is not read.
    expect(readSkill('.ai/rules/checks.md', ['---', 'triggers:', '  paths:', '    - packages/gates/**', '---'])).toMatchObject({ globs: [], problems: ['No description', 'No paths'] });
  });

  it('splits a comma-separated text into globs', () => {
    expect(readSkill('SKILL.md', ['---', 'description: d', 'globs: src/{a,b}/**, docs/*', 'features: Web', '---'])).toMatchObject({ name: 'skill', globs: ['src/{a,b}/**', 'docs/*'], features: ['Web'], problems: [] });
  });
});
