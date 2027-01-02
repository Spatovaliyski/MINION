import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CONFIG_FILE, REVIEWER_ROLE, roleAddress } from '@orc/contracts';
import { openStore } from '@orc/db';
import { waitFor } from '../testing/bench.ts';
import { crashScripts } from '../testing/crash-scripts.ts';
import { startTeam, type TeamBench } from '../testing/team-bench.ts';
import { post } from './post.ts';

// Each starts three daemons, and Git many times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

it.each([
  ['task created', { turns: 1, setups: 1 }],
  ['dispatched', { turns: 1, setups: 1 }],
  ['folder named', { turns: 1, setups: 1 }],
  ['folder made', { turns: 1, setups: 1 }],
  ['in the setup', { turns: 1, setups: 2 }],
  // The turn was cut off, so it has to be repeated. The agent is told that.
  ['turn started', { turns: 2, setups: 1 }],
  ['file written', { turns: 2, setups: 1 }],
  ['result submitted', { turns: 2, setups: 1 }],
  // From here on the agent has done its part and must not be asked again.
  ['turn ended', { turns: 1, setups: 1 }],
  // Unless the owner wrote while it worked, which nobody has read yet.
  ['turn ended', { turns: 2, setups: 1, message: 'Make it short' }],
  ['committed', { turns: 1, setups: 1 }],
  ['work stored', { turns: 1, setups: 1 }],
] as [string, { turns: number; setups: number; message?: string }][])('loses and repeats nothing after a crash: %s, %o', async (moment, expected) => {
  bench = await startTeam(crashScripts);
  const setup = "require('fs').appendFileSync('setup.log','ran;');setTimeout(()=>{},300)";
  await bench.commit({ [CONFIG_FILE]: JSON.stringify({ setup: `node -e "${setup}"` }), '.gitignore': 'setup.log\n' });
  const before = [await bench.git('rev-parse', 'HEAD'), readFileSync(path.join(bench.repo, '.git', 'config'), 'utf8')];
  await bench.app.stop();
  const dataDir = path.join(bench.dir, 'data');
  const side = openStore(path.join(dataDir, 'minion.db'));
  side.tx(w => {
    const letter = { key: 'the-goal', projectId: bench.projectId, taskId: null, sender: 'owner', recipient: 'lead', body: 'Make a file', wakes: true } as const;
    post(w, () => 'message-1', letter, Date.now());
  });
  side.close();

  const child = fork(path.join(import.meta.dirname, '..', 'testing', 'team-crash.ts'), [dataDir, moment, ...(expected.message ? [expected.message] : [])], { stdio: 'inherit', execArgv: [] });
  try {
    await waitFor('the crash', () => child.exitCode !== null || child.signalCode !== null, 40_000);
  } finally {
    child.kill('SIGKILL');
  }
  expect(readFileSync(path.join(dataDir, 'crashed'), 'utf8')).toBe(moment);
  await bench.restart();

  const { read } = bench.app.store;
  const task = await bench.until('the review', () => bench.tasks()[0]?.state === 'review' && bench.tasks()[0], 40_000);
  await bench.until('quiet', () => read.runningTurns().length === 0 && read.pendingMessages(bench.projectId, 'lead').length === 0);
  expect(bench.tasks()).toHaveLength(1);
  expect(await bench.git('show', `${task.branch}:a.txt`)).toBe('Once');
  expect(await bench.git('rev-list', '--count', `${task.baseSha}..${task.branch}`)).toBe('1');
  expect(task.headSha).toBe(await bench.git('rev-parse', task.branch!));
  expect(readFileSync(path.join(task.worktree!, 'setup.log'), 'utf8')).toBe('ran;'.repeat(expected.setups));
  expect(bench.events('turn.started').filter(event => read.session(event.sessionId!)?.taskId === task.id)).toHaveLength(expected.turns);
  // Each asked once: the reviewer, which says nothing here, and so then the Manager.
  expect(bench.events('message.created').flatMap(event => (event.type === 'message.created' && event.payload.message.badge === 'needs_review' ? [event.payload.message.recipient] : []))).toEqual([roleAddress(REVIEWER_ROLE), 'lead']);
  expect([task.nudges, task.errorCount, task.interruptions]).toEqual([0, 0, 0]);
  if (expected.message) expect(bench.prompts(new RegExp(`The owner wrote:\\n> ${expected.message}`))).toHaveLength(1);

  expect((await bench.git('worktree', 'list', '--porcelain')).match(/^worktree /gm)).toHaveLength(2);
  expect([await bench.git('rev-parse', 'HEAD'), readFileSync(path.join(bench.repo, '.git', 'config'), 'utf8')]).toEqual(before);
  expect(await bench.git('status', '--porcelain')).toBe('');
});
