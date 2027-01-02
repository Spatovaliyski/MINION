import type { DiffFile, ReviewFlag } from '@orc/contracts';
import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.ts';
import { findFlags } from './flags.ts';

/** Ways in which an agent could get a gate to pass, or a change past the flags, without being noticed. */
const config = parseConfig(
  JSON.stringify({
    gates: [
      { name: 'all', run: 'pnpm -r test' },
      { name: 'one', run: 'pnpm --filter @x/gates check' },
      { name: 'py', run: 'python -m pytest && python -m tools.run_checks' },
      { name: 'up', run: 'cd packages/a && node ../../scripts/verify.mjs' },
      { name: 'quoted', run: 'node "my tools/check it.mjs"' },
      { name: 'short', run: 'node tools/check' },
    ],
    protectedPaths: ['app/(admin)/**', 'app/[id]/page.ts', 'infra/'],
  }),
);

const flags = (path: string, lines: string[], more: Partial<DiffFile> = {}): ReviewFlag[] => {
  const count = (sign: string) => lines.filter(line => line.startsWith(sign)).length;
  const file: DiffFile = { path, status: 'M', oldPath: null, added: count('+'), removed: count('-'), ...more };
  return findFlags([file], `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,9 +1,9 @@\n${lines.join('\n')}\n`, config);
};
const kinds = (...args: Parameters<typeof flags>) => flags(...args).map(flag => flag.kind);

describe('package.json lines that look harmless', () => {
  it.each([
    [
      'a script moved into another section, so that `pnpm -r test` skips the package',
      ['   "scripts": {', '+  },', '+  "devDependencies": {', '     "test": "vitest run"', '   }'],
    ],
    ['a removed section header', ['-  "devDependencies": {', '-  },']],
    ['another package name, so that --filter finds nothing and succeeds', ['-  "name": "@x/gates",', '+  "name": "@x/gatez",']],
    ['a range that a shell reads as a redirection that succeeds', ['+    "slow": "1.0.0 || >=1.0.0",']],
  ])('flags %s', (_, lines) => {
    expect(kinds('packages/a/package.json', lines)).toEqual(['check_settings_changed']);
  });

  it('still lets ordinary ranges change', () => {
    const lines = ['-    "zod": "^4.0.0",', '+    "zod": "^3.1.0 || ^4.0.0",', '+    "left-pad": "1.0.0 - 2.0.0",', '+    "a": "~1.0 <1.5",', '+    "b": "18"'];
    expect(flags('package.json', lines)).toEqual([]);
  });
});

describe('files that stand in for a program or change how it runs', () => {
  it.each([
    'pnpm.cmd',
    'packages/a/vitest.bat',
    'node.exe',
    'pytest.py',
    'backend/pytest/__main__.py',
    'vitest.js',
    'node_modules/vitest/index.js',
    'tools/run_checks.py',
    'scripts/verify.mjs',
    'my tools/check it.mjs',
    'tools/check.js',
    'test/jest-e2e.json',
    '.yarn/releases/yarn-4.0.0.cjs',
    'patches/vitest@5.1.2.patch',
    '.mvn/maven.config',
    'mvnw',
    'gradle/wrapper/gradle-wrapper.properties',
    'Directory.Build.rsp',
    'override.cfg',
    'addons/gut',
    'mise.toml',
    'build/rules.mk',
  ])('flags %s', path => {
    expect(kinds(path, ['+x'])).toContain('gate_script_changed');
  });

  it.each(['.eslintignore', '.prettierrc', 'vitest.unit.config.ts', 'playwright-ct.config.ts', 'tsconfig-base.json', 'test/setup.ts', 'src/__tests__/global-setup.ts', '.flake8'])('flags %s as a setting', path => {
    expect(kinds(path, ['+x'])).toContain('check_settings_changed');
  });

  it('leaves look-alikes alone', () => {
    for (const path of ['src/setup.ts', 'src/node.ts', 'src/check.ts', 'docs/pytest.md', 'src/exercise.ts', 'src/patches.ts', 'src/test.ts']) {
      expect(flags(path, ['+x']), path).toEqual([]);
    }
  });
});

describe('protected paths', () => {
  it('takes folder names with brackets literally, which Next.js uses', () => {
    expect(kinds('app/(admin)/a.ts', ['+x'])).toEqual(['protected']);
    expect(kinds('app/[id]/page.ts', ['+x'])).toEqual(['protected']);
  });

  it('flags a protected folder that is replaced by a link', () => {
    expect(kinds('infra', ['+../elsewhere'])).toEqual(['protected']);
  });
});

describe('hidden test changes', () => {
  it.each([
    ['a lone carriage return, which ends a comment in JavaScript but not a line in Git', "+// note\rit.only('x', f);"],
    ['a line separator', "+// note\u2028it.only('x', f);"],
    ['a comment before the code', "+/**/ /* b */ it.only('x', f);"],
    ['the end of a comment before the code', "+ * done */ it.only('x', f);"],
    ['the bare end of a comment', "+*/ xit('x', f);"],
  ])('sees through %s', (_, line) => {
    expect(kinds('a.test.ts', [line])).toEqual(['tests_skipped']);
  });

  it('still ignores comments', () => {
    expect(flags('a.test.ts', ['+/* it.only( */', '+ * it.only(', '+ */', '+// */ it.only(', '+/** it.skip( */ // it.only('])).toEqual([]);
  });

  it('finds the parts of an attribute in a long line', () => {
    expect(kinds('A.cs', [`+[Fact(DisplayName = "${'long '.repeat(500)}", Skip = "x")]`])).toEqual(['tests_skipped']);
    expect(kinds('a.rs', [`+#[cfg_attr(any(${'windows, '.repeat(500)}), ignore)]`])).toEqual(['tests_skipped']);
  });

  it('cannot rule anything out for tests inside code files either when lines are missing', () => {
    const found = (path: string, status: DiffFile['status']) =>
      findFlags([{ path, status, oldPath: null, added: status === 'D' ? 0 : 9, removed: 9 }], '', config).map(flag => flag.kind);
    expect(found('src/lib.rs', 'M')).toEqual(['tests_removed', 'tests_skipped']);
    expect(found('src/lib.rs', 'D')).toEqual(['tests_removed']);
    expect(found('src/a.ts', 'M')).toEqual([]);
  });

  it('notices a patch that shows fewer lines than the file has, such as one page of several', () => {
    expect(kinds('a.test.ts', ['+x'], { added: 9 })).toEqual(['tests_skipped']);
    expect(kinds('a.test.ts', ['+x'], { added: 1, removed: 9 })).toEqual(['tests_removed', 'tests_skipped']);
    expect(kinds('package.json', ['+    "zod": "^4.0.0",'], { added: 9 })).toEqual(['gate_script_changed']);
  });
});

describe('package.json files made to be slow', () => {
  const COUNT = 10_000;
  const many = (entry: (i: number) => [string, string]) => Object.fromEntries(Array.from({ length: COUNT }, (_, i) => entry(i)));
  it.each<[string, unknown]>([
    ['a circle of scripts', { scripts: { test: 'pnpm s0', ...many(i => [`s${i}`, `pnpm s${(i + 1) % COUNT} test`]) } }],
    ['a pattern in each script', { scripts: { test: 'run-p s*', ...many(i => [`s${i}`, `run-p s${i}* a${i}:*`]) } }],
    ['many programs', { scripts: { test: Object.keys(many(i => [`b${i}`, ''])).join(' ') }, bin: many(i => [`b${i}`, `./b${i}.mjs`]) }],
    ['one endless command', { scripts: { test: 'a/'.repeat(500_000) } }],
    ['quotes', { scripts: { test: `"'`.repeat(300_000) } }],
    ['dots', { scripts: { test: '../'.repeat(300_000) } }],
    ['many long ways up', { scripts: { test: Array.from({ length: 300 }, (_, i) => `${'../'.repeat(1300)}${i}`).join(' ') } }],
    ['colons', { scripts: { test: ':'.repeat(500_000) } }],
  ])('follows %s', (_, manifest) => {
    const files = Array.from({ length: 2000 }, (_, i): DiffFile => ({ path: `${'d/'.repeat(i % 50)}f${i}.ts`, status: 'M', oldPath: null, added: 0, removed: 0 }));
    const text = JSON.stringify(manifest);
    const started = performance.now();
    findFlags(files, '', config, new Map([['package.json', text], ['packages/a/package.json', text]]));
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe('lines made to be slow', () => {
  it.each([
    ['a.test.ts', 'it.'],
    ['a.test.ts', 'it.a'],
    ['a.test.ts', 'test ('],
    ['a.test.ts', 'it  '],
    ['a.test.ts', '/**/'],
    ['a.test.ts', '/*'],
    ['a.test.ts', 'skip : '],
    ['ATests.cs', '[Test '],
    ['ATests.cs', '[a.'],
    ['ATests.cs', ',a'],
    ['a.rs', 'cfg_attr('],
    ['a.rs', '#[ '],
    ['test_a.py', '@a.'],
    ['test_a.py', 'pytestmark = '],
    ['a_test.go', 'func ('],
    ['test_a.gd', 'do_skip = '],
    ['package.json', '"a": '],
    ['Cargo.toml', 'a = { features = [], '],
    ['Cargo.toml', 'a = "1 '],
    ['Cargo.toml', 'features = [] '],
    ['go.mod', '= '],
  ])('reads a long line in %s made of %j', (path, piece) => {
    const long = piece.repeat(300_000 / piece.length);
    const started = performance.now();
    flags(path, [`+${long}`, `+[${long}`, `+x = { ${long}`]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
