import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ProjectRecord, TaskRecord } from '@orc/contracts';
import { createGit, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { makeRepo, testPlatform } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';
import { createNewestBase } from './newestBase.ts';

// The whole way through a task is in conflicts.test.ts. This is what must not get lost when Git says no.
let dir: string;
let task: TaskRecord;
const platform = testPlatform(tmpdir());
const at = (...parts: string[]) => path.join(dir, ...parts);
const project = () => ({ id: 'p', rootPath: at('repo'), baseBranch: 'main' }) as ProjectRecord;
const run = (folder: string, ...args: string[]) => runGit(platform, at(folder), ...args);
const commit = async (folder: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(at(folder, name)), { recursive: true });
    writeFileSync(at(folder, name), text);
  }
  await run(folder, 'add', '--all', '--force');
  await run(folder, 'commit', '--quiet', '-m', 'x');
};
const newest = (change: (git: Git) => Partial<Git> = () => ({})) => {
  const git = createGit({ platform });
  const read = { task: () => task, tasks: () => [] };
  const tx = (work: (w: unknown) => unknown) => work({ updateTask: (_: string, patch: Partial<TaskRecord>) => void (task = { ...task, ...patch }) });
  return createNewestBase({ store: { read, tx }, clock: Date.now, log: () => {} } as unknown as Core, { ...git, ...change(git) });
};

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'orc-newest-'));
  await makeRepo(platform, at('repo'), { 'mine.txt': 'old\n', 'shared.txt': 'one\n', '.gitignore': 'vendor\n' });
  await run('repo', 'worktree', 'add', '--quiet', '-b', 'work', at('work'));
  const baseSha = await run('repo', 'rev-parse', 'HEAD');
  task = { id: 't', title: 'T', kind: 'work', machineId: null, worktree: at('work'), branch: 'work', baseSha, headSha: null, conflict: null, bringing: null } as unknown as TaskRecord;
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

it('leaves what somebody writes just before the merge, and does without it', async () => {
  await commit('repo', { 'theirs.txt': 'x' });
  const one = newest(git => ({
    mergeBaseInto: async (...input) => {
      writeFileSync(at('work', 'mine.txt'), 'by the owner\n');
      return git.mergeBaseInto(...input);
    },
  }));
  expect(await one.bring(project(), 't')).toBeNull();
  expect(readFileSync(at('work', 'mine.txt'), 'utf8')).toBe('by the owner\n');
  expect(task.bringing).toBeNull();
});

it('is no obstacle for a task when a link leads out of its folder', async () => {
  mkdirSync(at('outside'));
  symlinkSync(at('outside'), at('work', 'vendor'), 'junction');
  await commit('repo', { 'vendor/a.txt': 'x' });
  for (let tries = 0; tries < 2; tries += 1) expect(await newest().bring(project(), 't')).toBeNull();
  expect(task.bringing).toBeNull();
  expect(existsSync(at('outside', 'a.txt'))).toBe(false);
});

it('never touches a conflict that its worker resolves', async () => {
  await commit('work', { 'shared.txt': 'mine\n' });
  await commit('repo', { 'shared.txt': 'theirs\n' });
  expect(await newest().bring(project(), 't')).toMatchObject({ kind: 'conflict', conflict: { files: ['shared.txt'] } });
  task = { ...task, bringing: null };
  const before = await run('work', 'rev-parse', 'HEAD');
  expect(await newest().bring(project(), 't')).toBeNull();
  expect(await run('work', 'rev-parse', 'HEAD')).toBe(before);
  expect(await run('work', 'diff', '--name-only', '--diff-filter=U')).toBe('shared.txt');
});
