import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { explore, type Explored } from '../explore.ts';
import { indexFiles } from '../indexer.ts';
import type { FileEntry } from '../types.ts';

// The code of this whole repository is read, which takes about 3 s, and longer on a busy computer.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const ROOT = join(import.meta.dirname, '../../../..');

/** What somebody who works on this repository asks, and the files without which an answer isn't one. */
const QUESTIONS: readonly [question: string, needed: string[]][] = [
  ['How does a task get merged?', ['apps/daemon/src/merging/merge.ts', 'apps/daemon/src/merging/merging.ts']],
  ['Who decides about a dangerous command?', ['packages/core/src/danger/check.ts', 'apps/daemon/src/turns/danger.ts']],
  ['Where are messages to a worker sent?', ['apps/daemon/src/tasks/post.ts', 'apps/daemon/src/tasks/tasks.ts']],
  ['How does the scheduler choose an account for a task?', ['packages/core/src/schedule.ts']],
  ['How are secrets removed from the output of an agent?', ['apps/daemon/src/redact.ts']],
  ['What happens to programs that are left over after a crash?', ['apps/daemon/src/recovery.ts']],
  ['How do live events reach the page?', ['apps/daemon/src/http/events.ts', 'apps/web/src/services/Live.ts']],
  ['Where do I add a database migration?', ['packages/db/src/migrations.ts']],
  ['Who uses createFlagReader?', ['apps/daemon/src/merging/flags.ts', 'apps/daemon/src/merging/merging.ts']],
  ['How is a phone paired?', ['apps/daemon/src/access/devices.ts']],
  ['What decides the next state of a task?', ['packages/core/src/transition.ts']],
  ['Where is the worktree of a task created?', ['packages/git/src/worktrees.ts', 'apps/daemon/src/tasks/workspace.ts']],
  ['Which changes need the owner before a merge?', ['packages/gates/src/flags.ts', 'apps/daemon/src/merging/flags.ts']],
  ['Where are the pictures of a message stored?', ['apps/daemon/src/pictures/pictures.ts']],
  ['How are the instructions for the Manager built?', ['packages/core/src/instructions.ts']],
  ['What ends a turn when the agent has gone silent?', ['apps/daemon/src/turns/silence.ts', 'apps/daemon/src/turns/runner.ts']],
];

const sourcesOf = (folder: string): string[] =>
  readdirSync(join(ROOT, folder)).flatMap(name => {
    const source = `${folder}/${name}/src`;
    if (!existsSync(join(ROOT, source))) return [];
    return readdirSync(join(ROOT, source), { recursive: true, withFileTypes: true })
      .filter(file => file.isFile())
      .map(file => join(file.parentPath, file.name).slice(ROOT.length + 1).replaceAll('\\', '/'));
  });

let entries: FileEntry[];
let answers: { needed: string[]; answer: Explored }[];
beforeAll(async () => {
  const read = (path: string): Promise<Buffer> => readFile(join(ROOT, path));
  const files = ['apps', 'packages'].flatMap(sourcesOf).concat('packages/contracts/package.json', 'packages/core/package.json', 'packages/git/package.json', 'packages/gates/package.json', 'packages/db/package.json');
  ({ entries } = await indexFiles({ files: files.sort().map(path => ({ path })), read }));
  answers = [];
  for (const [query, needed] of QUESTIONS) answers.push({ needed, answer: await explore({ query, entries, read: async path => (await read(path)).toString() }) });
});

it('asks for files that are there', () => {
  const paths = new Set(entries.map(({ path }) => path));
  expect(QUESTIONS.flatMap(([, needed]) => needed).filter(path => !paths.has(path)), 'moved files: change them in QUESTIONS').toEqual([]);
});

// Measured on 2027-01-01: code of 15 of the 24 needed files, and 21 named. Less than that by a few is
// what a change of the repository does, and more is a ranking that has become worse.
it('finds the needed files', () => {
  const count = (has: (answer: Explored, path: string) => boolean): number => answers.reduce((sum, { needed, answer }) => sum + needed.filter(path => has(answer, path)).length, 0);
  const missing = answers.flatMap(({ needed, answer }, i) => needed.filter(path => !answer.files.includes(path) && !answer.mentioned.includes(path)).map(path => `${QUESTIONS[i]![0]} ${path}`));
  expect(count((answer, path) => answer.files.includes(path)), 'with code').toBeGreaterThanOrEqual(12);
  expect(count((answer, path) => answer.files.includes(path) || answer.mentioned.includes(path)), missing.join('\n')).toBeGreaterThanOrEqual(18);
});

it('keeps every answer short', () => {
  for (const { answer } of answers) expect(answer.tokens).toBeLessThanOrEqual(3000);
});
