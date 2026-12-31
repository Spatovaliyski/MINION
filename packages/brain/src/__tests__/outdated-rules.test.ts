import { describe, expect, it } from 'vitest';
import { outdatedRules, type RuleFile } from '../outdated-rules.ts';

const rule = (name: string, ...globs: string[]): RuleFile => ({
  path: `.ai/rules/${name}.md`,
  text: `---\ndescription: About ${name}\npaths:\n${globs.map(glob => `  - ${glob}\n`).join('')}---\n# ${name}\n`,
});

describe('outdatedRules', () => {
  it('names the rules whose files were changed', () => {
    const rules = [rule('gates', 'packages/gates/**'), rule('web', 'apps/web/**', 'design/*.md'), rule('db', 'packages/db')];

    expect(outdatedRules(rules, ['packages/gates/src/flags.ts', 'design/colors.md'])).toEqual(['.ai/rules/gates.md', '.ai/rules/web.md']);
    expect(outdatedRules(rules, ['README.md'])).toEqual([]);
  });

  it('leaves out a rule that was changed too', () => {
    expect(outdatedRules([rule('gates', 'packages/gates/**', '.ai/**')], ['packages/gates/a.ts', '.ai/rules/gates.md'])).toEqual([]);
  });

  it('reads files with Windows line ends, and passes over those without paths', () => {
    const windows = rule('gates', 'packages/gates/**');
    const files = [{ ...windows, text: `\uFEFF${windows.text.replaceAll('\n', '\r\n')}` }, { path: '.ai/rules/bare.md', text: '# No front matter about packages/gates/a.ts\n' }];

    expect(outdatedRules(files, ['packages/gates/a.ts'])).toEqual(['.ai/rules/gates.md']);
  });

  it('stays fast on rules made to be slow', () => {
    const slow = Array.from({ length: 200 }, (_, i) => rule(`r${i}`, ...Array.from({ length: 50 }, () => `${'**/a/'.repeat(39)}b`)));
    const changed = Array.from({ length: 2000 }, (_, i) => `${'a/'.repeat(39)}${i}`);
    const started = performance.now();

    expect(outdatedRules(slow, changed)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
