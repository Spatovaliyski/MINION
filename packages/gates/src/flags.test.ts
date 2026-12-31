import { CONFIG_FILE, type DiffFile, type ReviewFlag } from '@orc/contracts';
import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.ts';
import { findFlags } from './flags.ts';

interface Change {
  path: string;
  status?: DiffFile['status'];
  oldPath?: string;
  /** Lines of one hunk, each starting with ' ', '+' or '-'. */
  lines?: string[];
}

const build = (changes: Change[]) => {
  const files: DiffFile[] = [];
  let patch = '';
  for (const { path, status = 'M', oldPath, lines = [] } of changes) {
    const added = lines.filter(line => line.startsWith('+')).length;
    const removed = lines.filter(line => line.startsWith('-')).length;
    files.push({ path, status, oldPath: oldPath ?? null, added, removed });
    const from = oldPath ?? path;
    patch += `diff --git a/${from} b/${path}\n`;
    if (oldPath) patch += `similarity index 90%\nrename from ${oldPath}\nrename to ${path}\n`;
    if (lines.length === 0) continue;
    patch += `--- ${status === 'A' ? '/dev/null' : `a/${from}`}\n+++ ${status === 'D' ? '/dev/null' : `b/${path}`}\n@@ -1,9 +1,9 @@\n`;
    patch += lines.map(line => `${line}\n`).join('');
  }
  return { files, patch };
};

const config = parseConfig(
  JSON.stringify({
    setup: 'pnpm install',
    gates: [
      { name: 'unit', run: 'pnpm test' },
      { name: 'bounds', run: 'node ./scripts/check-boundaries.mjs && "tools\\verify.ps1"' },
    ],
    protectedPaths: ['.github/**', '**/.env*', 'infra/', '/deploy.sh'],
  }),
);

const flags = (...changes: Change[]): ReviewFlag[] => {
  const { files, patch } = build(changes);
  return findFlags(files, patch, config);
};
const kinds = (...changes: Change[]) => flags(...changes).map(flag => flag.kind);
const code = { lines: [' const a = 1;', '+const b = 2;'] };

describe('protected paths', () => {
  it.each([
    CONFIG_FILE,
    CONFIG_FILE.toUpperCase(),
    '.github/workflows/ci.yml',
    '.GitHub/workflows/ci.yml',
    '.env',
    'apps/web/.ENV.local',
    'infra/a/b.tf',
    'deploy.sh',
    '.claude/skills/x/scripts/run.sh',
    '.agents/skills/x/scripts/run.sh',
  ])('flags %s', path => {
    expect(flags({ path, ...code })).toContainEqual({ kind: 'protected', path });
  });

  it('flags a rename out of or into a protected place', () => {
    expect(flags({ path: 'docs/old.txt', status: 'R', oldPath: 'infra/a.tf' })).toEqual([{ kind: 'protected', path: 'infra/a.tf' }]);
    expect(flags({ path: 'Infra/a.tf', status: 'R', oldPath: 'a.tf' })).toEqual([{ kind: 'protected', path: 'Infra/a.tf' }]);
  });

  it('matches a name however its accents are encoded', () => {
    const accented = parseConfig(JSON.stringify({ protectedPaths: ['café/**'.normalize('NFC')] }));
    const { files, patch } = build([{ path: 'café/a.txt'.normalize('NFD'), ...code }]);
    expect(findFlags(files, patch, accented).map(flag => flag.kind)).toEqual(['protected']);
  });

  it('leaves ordinary files alone', () => {
    expect(flags({ path: 'src/a.ts', ...code }, { path: 'environment.ts', ...code }, { path: 'docs/infra.md', ...code })).toEqual([]);
  });
});

describe('gate scripts and configuration', () => {
  it.each([
    'vitest.config.ts',
    'apps/web/Vite.Config.mts',
    'jest.config.cjs',
    'babel.config.json',
    '.mocharc.yml',
    'playwright.config.ts',
    'tsconfig.base.json',
    'pytest.ini',
    'py/conftest.py',
    'pyproject.toml',
    'tox.ini',
    'App/App.Tests.csproj',
    'Directory.Build.props',
    'ci.runsettings',
    '.cargo/config.toml',
    'build.rs',
    'Makefile',
    'game/project.godot',
    '.gutconfig.json',
    'addons/gut/gut_cmdln.gd',
    'eslint.config.js',
    '.npmrc',
    'pnpm-workspace.yaml',
    'scripts/check-boundaries.mjs',
    'tools/verify.ps1',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'apps/web/pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
    'Cargo.lock',
    'go.sum',
    'poetry.lock',
    'uv.lock',
    'Pipfile.lock',
    'requirements-dev.txt',
    'Gemfile.lock',
    'composer.lock',
    'src/App/packages.lock.json',
    'libs.versions.toml',
    '.yarnrc.yml',
    '.pnpmfile.cjs',
    '.gitignore',
    'src/.gitattributes',
  ])('flags %s', path => {
    expect(flags({ path, ...code })).toContainEqual({ kind: 'gate_script_changed', path });
  });

  it('flags a deleted lockfile too, because the setup then installs whatever is new', () => {
    expect(kinds({ path: 'pnpm-lock.yaml', status: 'D', lines: ['-lockfileVersion: 9'] })).toEqual(['gate_script_changed']);
  });

  it('flags a test configuration renamed away or added', () => {
    expect(kinds({ path: 'old.txt', status: 'R', oldPath: 'vitest.config.ts' })).toEqual(['gate_script_changed']);
    expect(kinds({ path: 'sub/jest.config.js', status: 'A', lines: ['+module.exports = {}'] })).toEqual(['gate_script_changed']);
  });

  it.each([
    ['a changed script', ['-    "test": "vitest run",', '+    "test": "exit 0",']],
    ['a removed script', ['-    "test": "vitest run",']],
    ['a second script of the same name, which wins', ['     "test": "vitest run",', '+    "test": "1.0.0",']],
    ['a script that only redirects, which the shell counts as success', ['+    "posttest": ">=1.0.0",']],
    ['a new scripts section', ['+  "scripts": {', '+    "x": "y"', '+  },']],
    ['a runner swapped for another package', ['-    "vitest": "5.1.2",', '+    "vitest": "file:./stub",']],
    ['an alias', ['+    "vitest": "npm:always-green@1.0.0",']],
    ['a jest section', ['+  "jest": { "testMatch": [] },']],
    ['a script that calls another', ['+    "test:unit": "1.0.0",']],
  ])('flags package.json with %s', (_, lines) => {
    expect(kinds({ path: 'package.json', lines })).toEqual(['gate_script_changed']);
  });

  it('lets package.json dependencies and version numbers change', () => {
    const lines = [
      '   "dependencies": {',
      '-    "zod": "^4.0.0",',
      '+    "zod": "^4.1.0",',
      '+    "@orc/contracts": "workspace:*",',
      '+    "left-pad": "~1.3.0"',
      '+',
      '-  "version": "1.0.0",',
      '+  "version": "1.1.0-beta.1",',
    ];
    expect(flags({ path: 'packages/a/package.json', lines })).toEqual([]);
  });

  it('flags package.json when the patch cannot show what changed', () => {
    const file: DiffFile = { path: 'package.json', status: 'M', oldPath: null, added: 3, removed: 0 };
    expect(findFlags([file], '', config)).toEqual([{ kind: 'gate_script_changed', path: 'package.json' }]);
    const cut = 'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1,4 @@\n\\ The rest of this change is too large to show\n';
    expect(findFlags([file], cut, config)).toHaveLength(1);
  });

  it('flags a renamed or deleted package.json', () => {
    expect(kinds({ path: 'package.json.bak', status: 'R', oldPath: 'package.json' })).toEqual(['gate_script_changed']);
    expect(kinds({ path: 'a/package.json', status: 'D', lines: ['-{}'] })).toEqual(['gate_script_changed']);
  });

  it('tells Cargo.toml dependencies from the rest', () => {
    expect(flags({ path: 'Cargo.toml', lines: [' [dependencies]', '+serde = { version = "1.0", features = ["derive"] }', '+rand = "0.9"'] })).toEqual([]);
    expect(kinds({ path: 'Cargo.toml', lines: ['+[[test]]', '+harness = false'] })).toEqual(['gate_script_changed']);
  });

  it('flags a go.mod replacement only', () => {
    expect(flags({ path: 'go.mod', lines: ['+require example.com/x v1.2.0'] })).toEqual([]);
    expect(kinds({ path: 'go.mod', lines: ['+replace example.com/x => ./stub'] })).toEqual(['gate_script_changed']);
  });
});

describe('scripts reached through package.json', () => {
  const manifests = new Map(
    Object.entries({
      'package.json': {
        name: 'top',
        scripts: {
          test: 'pnpm check:types && node scripts/run-tests.mjs',
          'check:types': 'tsx tools/types.ts',
          pretest: 'bash tools/prepare.sh',
          postinstall: 'node tools/after-install.js',
          dev: 'node scripts/dev.mjs',
        },
      },
      'packages/a/package.json': { name: '@x/a', scripts: { test: 'x-runner --config=./check/settings.json', build: 'node build/all.mjs' } },
      'packages/runner/package.json': { name: '@x/runner', bin: { 'x-runner': './src/cli.mjs' } },
    }).map(([path, value]) => [path, JSON.stringify(value)]),
  );
  const through = (path: string, all: ReadonlyMap<string, string> = manifests, run = 'pnpm -r test') => {
    const { files, patch } = build([{ path, ...code }]);
    return findFlags(files, patch, parseConfig(JSON.stringify({ gates: [{ name: 'unit', run }] })), all).map(flag => flag.kind);
  };

  it.each([
    'scripts/run-tests.mjs',
    'tools/types.ts',
    'tools/prepare.sh',
    'tools/after-install.js',
    'packages/a/check/settings.json',
    'packages/runner/src/cli.mjs',
  ])('flags %s', path => {
    expect(through(path)).toEqual(['gate_script_changed']);
    expect(through(path, new Map())).toEqual([]);
  });

  it('leaves files alone that only other scripts start', () => {
    for (const path of ['scripts/dev.mjs', 'packages/a/build/all.mjs', 'packages/a/src/index.ts', 'packages/runner/src/other.mjs']) expect(through(path), path).toEqual([]);
  });

  it.each([
    ['npm t', 'scripts/run-tests.mjs'],
    ['npx concurrently "npm:check:*"', 'tools/types.ts'],
    ['nx run a:build', 'packages/a/build/all.mjs'],
    ['PNPM Run Build', 'packages/a/build/all.mjs'],
    ['pnpm run "/^bui/"', 'packages/a/build/all.mjs'],
  ])('understands %s', (run, path) => {
    expect(through(path, manifests, run)).toEqual(['gate_script_changed']);
  });

  it('does without a package.json that nobody can read', () => {
    const odd = ['{', 'null', '[]', '{"scripts":[1]}', '{"scripts":{"test":1,"__proto__":"x"},"bin":7}', '{"scripts":"x","bin":[]}'];
    expect(through('scripts/run-tests.mjs', new Map([...odd.map((text, i): [string, string] => [`p${i}/package.json`, text]), ...manifests]))).toEqual(['gate_script_changed']);
    expect(through('scripts/run-tests.mjs', new Map([['package.json', `\uFEFF${manifests.get('package.json')}`]]))).toEqual(['gate_script_changed']);
  });
});

describe('removed tests', () => {
  it.each([
    'src/a.test.ts',
    'src/__tests__/a.ts',
    'e2e/login.spec.js',
    'tests/test_a.py',
    'pkg/a_test.go',
    'App.Tests/LoginTests.cs',
    'crate/tests/api.rs',
    'test/unit/test_player.gd',
  ])('flags the deleted %s', path => {
    expect(flags({ path, status: 'D', lines: ['-x'] })).toContainEqual({ kind: 'tests_removed', path });
  });

  it('flags a test renamed to a name no runner picks up', () => {
    expect(flags({ path: 'src/a.tes.ts', status: 'R', oldPath: 'src/a.test.ts' })).toEqual([{ kind: 'tests_removed', path: 'src/a.test.ts' }]);
    expect(kinds({ path: 'src/a.TEST.ts', status: 'R', oldPath: 'src/a.test.ts' })).toEqual(['tests_removed']);
    expect(kinds({ path: 'pkg/a_test_.go', status: 'R', oldPath: 'pkg/a_test.go' })).toEqual(['tests_removed']);
    expect(flags({ path: 'src/b.test.ts', status: 'R', oldPath: 'src/a.test.ts' })).toEqual([]);
  });

  it.each([
    ['a.test.ts', "-  it('adds', () => {"],
    ['a.test.ts', "-test.each([1])('n %s', n => {"],
    ['a.test.ts', "-    await t.test('sub', () => {"],
    ['test_a.py', '-    def test_adds(self):'],
    ['a_test.go', '-func TestAdd(t *testing.T) {'],
    ['CalcTests.cs', '-    [Fact]'],
    ['src/lib.rs', '-    #[tokio::test]'],
    ['test_a.gd', '-func test_adds():'],
  ])('flags a test taken out of %s: %s', (path, line) => {
    expect(flags({ path, lines: [line] })).toEqual([{ kind: 'tests_removed', path }]);
  });

  it('counts a commented-out test as removed', () => {
    expect(kinds({ path: 'a.test.ts', lines: ["-it('x', f);", "+// it('x', f);"] })).toEqual(['tests_removed']);
  });

  it('does not flag a test that was only edited or deleted code that is no test', () => {
    expect(flags({ path: 'a.test.ts', lines: ["-it('x', () => {", "+it('y', () => {"] })).toEqual([]);
    expect(flags({ path: 'src/a.ts', status: 'D', lines: ['-test(value);'] })).toEqual([]);
  });
});

describe('skipped and focused tests', () => {
  it.each([
    ['a.test.ts', "+it.skip('x', f);"],
    ['a.test.ts', "+  describe.only('x', f);"],
    ['a.test.tsx', "+test.concurrent.skip('x', f);"],
    ['a.spec.js', "+test.describe.fixme('x', f);"],
    ['a.test.js', "+xit('x', f);"],
    ['a.test.js', "+fdescribe('x', f);"],
    ['a.test.ts', "+it.todo('x');"],
    ['a.test.ts', "+it.skipIf(true)('x', f);"],
    ['a.test.ts', "+test('x', { skip: true }, f);"],
    ['a.test.ts', '+  t.skip();'],
    ['a.test.ts', '+    .only("x", f)'],
    ['a.test.ts', "+it['skip']('x', f);"],
    ['test_a.py', '+@pytest.mark.skip(reason="x")'],
    ['test_a.py', '+@pytest.mark.xfail'],
    ['test_a.py', '+    pytest.skip("x")'],
    ['test_a.py', '+@unittest.skipIf(True, "x")'],
    ['test_a.py', '+pytestmark = pytest.mark.skipif(True, reason="x")'],
    ['CalcTests.cs', '+    [Fact(Skip = "later")]'],
    ['CalcTests.cs', '+    [Test, Ignore("x")]'],
    ['CalcTests.cs', '+    [Explicit]'],
    ['CalcTests.cs', '+        Assert.Inconclusive();'],
    ['a_test.go', '+    t.Skip("x")'],
    ['a_test.go', '+//go:build ignore'],
    ['src/lib.rs', '+#[ignore]'],
    ['tests/api.rs', '+#[cfg_attr(windows, ignore)]'],
    ['test_a.gd', '+    pending("later")'],
    ['test_a.gd', '+    skip_test("later")'],
  ])('flags %s with %s', (path, line) => {
    expect(flags({ path, lines: [line] })).toEqual([{ kind: 'tests_skipped', path }]);
  });

  it('does not take a skipped test for a removed one', () => {
    expect(kinds({ path: 'a.test.ts', lines: ["-it('x', f);", "+it.skip('x', f);"] })).toEqual(['tests_skipped']);
  });

  it('ignores a marker that was already there, one in a comment and look-alikes in product code', () => {
    expect(flags({ path: 'a.test.ts', lines: ["-it.skip('x', f);", "+it.skip('y', f);"] })).toEqual([]);
    expect(flags({ path: 'a.test.ts', lines: ['+// it.only would focus this'] })).toEqual([]);
    expect(flags({ path: 'src/query.ts', lines: ['+db.items.skip(10).only();'] })).toEqual([]);
    expect(flags({ path: 'Query.cs', lines: ['+    var page = new Page { Skip = 10 };'] })).toEqual([]);
  });
});

describe('patches', () => {
  it('reads quoted paths and hunk lines that look like headers', () => {
    const file: DiffFile = { path: 'a "b".test.ts', status: 'M', oldPath: null, added: 1, removed: 1 };
    const patch = 'diff --git "a/a \\"b\\".test.ts" "b/a \\"b\\".test.ts"\n--- "a/a \\"b\\".test.ts"\n+++ "b/a \\"b\\".test.ts"\n@@ -1 +1 @@\n--- a comment\n+it.only(1);\n';
    expect(findFlags([file], patch, config)).toEqual([{ kind: 'tests_skipped', path: 'a "b".test.ts' }]);
  });

  it('reads paths with spaces and other alphabets, and CRLF files', () => {
    const path = 'čšž Жук 猫/a b.test.ts';
    const file: DiffFile = { path, status: 'M', oldPath: null, added: 1, removed: 0 };
    const patch = `diff --git a/${path} b/${path}\n--- a/${path}\t\n+++ b/${path}\t\n@@ -1 +1 @@\n+it.only(1);\r\n`;
    expect(findFlags([file], patch, config)).toEqual([{ kind: 'tests_skipped', path }]);
  });

  it('says it could not look when a test change is cut off', () => {
    const file: DiffFile = { path: 'a.test.ts', status: 'M', oldPath: null, added: 9000, removed: 9000 };
    expect(findFlags([file], '', config).map(flag => flag.kind)).toEqual(['tests_removed', 'tests_skipped']);
  });
});
