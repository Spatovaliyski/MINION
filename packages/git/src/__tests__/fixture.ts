import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Platform } from '@orc/contracts';
import { createPlatform } from '@orc/platform';
import { vi } from 'vitest';
import { createGit, type GitOptions } from '../index.ts';

// Each operation starts several Git processes, which is slow while other test suites run.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** Copied for each test: making it takes several Git programs, a copy none. */
let first: { folder: string; base: string } | null = null;

/** A throwaway repository in a path with spaces and other letters, isolated from this machine's Git configuration. */
export const createFixture = (globalConfig = '[core]\n\tautocrlf = false\n') => {
  const top = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'orc git-')));
  const repo = path.join(top, 'Мой проект 日本');
  const configFile = path.join(top, 'global.gitconfig');
  writeFileSync(configFile, `[user]\n\tname = Owner\n\temail = owner@example.com\n${globalConfig}`);
  const isolated = { GIT_CONFIG_GLOBAL: configFile, GIT_CONFIG_NOSYSTEM: '1' };

  const real = createPlatform({ dataDir: path.join(top, 'data') });
  const platform: Platform = { ...real, minimalEnv: (extra, options) => real.minimalEnv({ ...isolated, ...extra }, options) };
  const git = (options: Partial<GitOptions> = {}) => createGit({ platform, ...options });

  /** Git with this environment in addition, as an agent would run it. */
  const as = (extra: Readonly<Record<string, string>>) => (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, env: platform.minimalEnv(extra), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }).trimEnd();
  /** Git as the owner would run it. */
  const raw = as({});
  const put = (folder: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), text);
    }
  };
  const read = (folder: string, name: string) => readFileSync(path.join(folder, name), 'utf8');
  const commit = (folder: string, files: Record<string, string>, message = 'change') => {
    put(folder, files);
    raw(folder, 'add', '-A');
    raw(folder, 'commit', '-q', '-m', message);
    return raw(folder, 'rev-parse', 'HEAD');
  };

  /** A program that a repository tries to start. `ran()` says which ones did, and forgets them. */
  const trapFile = path.join(top, 'trapped');
  const trap = (name: string) => {
    const script = path.join(top, `${name}.sh`);
    writeFileSync(script, `#!/bin/sh\necho ${name} >> "${trapFile.replaceAll('\\', '/')}"\ncat\n`);
    chmodSync(script, 0o755);
    return `"${script.replaceAll('\\', '/')}"`;
  };
  const ran = () => {
    const names = existsSync(trapFile) ? readFileSync(trapFile, 'utf8').trim().split('\n') : [];
    rmSync(trapFile, { force: true });
    return [...new Set(names)].sort();
  };

  if (first) cpSync(first.folder, repo, { recursive: true });
  else {
    mkdirSync(repo);
    raw(repo, 'init', '-q', '-b', 'main');
    const made = commit(repo, { 'a.txt': 'one\ntwo\nthree\n', 'src/b.txt': 'b\n', '.gitignore': 'node_modules\n.env\n' }, 'first');
    const folder = mkdtempSync(path.join(process.env.ORC_TEST_FOLDER ?? os.tmpdir(), 'orc-template-'));
    cpSync(repo, folder, { recursive: true });
    first = { folder, base: made };
  }
  const { base } = first;

  return {
    top,
    repo,
    base,
    platform,
    git,
    raw,
    as,
    put,
    read,
    commit,
    trap,
    ran,
    tree: (name: string) => path.join(top, 'trees', name),
    clean: () => rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
};
export type Fixture = ReturnType<typeof createFixture>;

export const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: { code?: string }) => error.code,
  );
