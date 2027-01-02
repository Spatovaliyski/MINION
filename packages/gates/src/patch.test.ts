import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DiffFile } from '@orc/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseConfig } from './config.ts';
import { findFlags } from './flags.ts';

/** Real Git output, made with the options packages/git uses. */
let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'core.quotePath=false', '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(repo, '.git', 'no-such-config'), GIT_CONFIG_NOSYSTEM: '1' },
  });
const write = (name: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  writeFileSync(path.join(repo, name), text);
};

beforeAll(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'orc patch Жук-'));
});
afterAll(() => rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('flags on real Git output', () => {
  it('finds each kind through renames, spaces and other alphabets', () => {
    const tests = Array.from({ length: 20 }, (_, i) => `it('case ${i}', () => {});\n`).join('');
    const pkg = (scripts: string, zod: string) => `{\n  "name": "x",\n  "scripts": {\n    ${scripts}\n  },\n  "dependencies": {\n    "zod": "${zod}"\n  }\n}\n`;
    write('package.json', pkg('"test": "vitest run"', '^4.0.0'));
    write('a b/package.json', pkg('"test": "vitest run"', '^4.0.0'));
    write('čšž 猫/sum test.test.ts', tests);
    write('gone_test.go', 'func TestA(t *testing.T) {}\n');
    write('old.test.ts', tests);
    write('.env', '');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'base');

    write('package.json', pkg('"test": "exit 0"', '^4.0.0'));
    write('a b/package.json', pkg('"test": "vitest run"', '^4.1.0'));
    write('čšž 猫/sum test.test.ts', tests.replace("it('case 3'", "it.only('case 3'").replace("it('case 9', () => {});\n", ''));
    rmSync(path.join(repo, 'gone_test.go'));
    renameSync(path.join(repo, 'old.test.ts'), path.join(repo, 'old.txt'));
    rmSync(path.join(repo, '.env'));
    git('add', '-A');
    git('commit', '-qm', 'change');

    const statuses = git('diff-tree', '-r', '-z', '--name-status', '--find-renames=50%', 'HEAD~1', 'HEAD').split('\0').filter(Boolean);
    const files: DiffFile[] = [];
    for (let i = 0; i < statuses.length; i++) {
      const status = statuses[i]![0] as DiffFile['status'];
      const oldPath = status === 'R' ? statuses[++i]! : null;
      files.push({ path: statuses[++i]!, status, oldPath, added: status === 'R' ? 0 : 1, removed: status === 'R' ? 0 : 1 });
    }
    const patch = git('diff-tree', '-r', '-p', '--unified=3', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--find-renames=50%', 'HEAD~1', 'HEAD');

    expect(findFlags(files, patch, parseConfig(null))).toEqual([
      { kind: 'protected', path: '.env' },
      { kind: 'check_settings_changed', path: 'package.json' },
      { kind: 'tests_removed', path: 'gone_test.go' },
      { kind: 'tests_removed', path: 'old.test.ts' },
      { kind: 'tests_removed', path: 'čšž 猫/sum test.test.ts' },
      { kind: 'tests_skipped', path: 'čšž 猫/sum test.test.ts' },
    ]);
  });
});
