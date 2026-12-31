import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { agentTempName, type Id, type ProviderId } from '@orc/contracts';
import { asideOf } from '@orc/git';
import { startApp } from '../app.ts';
import { newKey, pairLocal, startBench, testPlatform, waitFor, type Bench } from '../testing/bench.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, submit, worker, write } from '../testing/team-bench.ts';
import { scratchFolder } from './agentTemp.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench | null = null;
afterEach(async () => {
  await bench?.stop();
  bench = null;
});

/** What a program of this account would leave. */
const leaveFile = (dataDir: string, provider: ProviderId, id: Id): string => {
  const folder = path.join(scratchFolder(dataDir), agentTempName({ provider, id }), 'claude', 'C--work', 'session');
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'left.txt');
  writeFileSync(file, 'x'.repeat(1000));
  return file;
};

it('stores the work of a cancelled task on its branch before its folder goes, and leaves the others alone', async () => {
  const team = await startTeam([
    manager(say('Fine')),
    worker({ type: 'next', steps: ({ request }) => (request.prompt.includes('Stay at work') ? [write('half.txt'), ...idle] : [write('a.txt'), submit()]) }),
  ]);
  bench = team;
  const dataDir = path.join(team.dir, 'data');
  const [cancelled, waiting] = [await team.addTask({ title: 'Cancelled' }), await team.addTask({ title: 'Waiting' })];
  const { worktree, branch } = await team.inState(cancelled, 'review');
  await team.inState(waiting, 'review');
  writeFileSync(path.join(worktree!, 'by-hand.txt'), 'Never committed\n');
  await team.browser.call('taskAction', { params: { id: cancelled }, body: { action: 'cancel' } });
  const running = await team.addTask({ title: 'Running', brief: 'Stay at work' });
  await team.until('the half finished file', () => team.task(running).worktree !== null && existsSync(path.join(team.task(running).worktree!, 'half.txt')));
  await team.until('its turn', () => team.app.store.read.runningTurns({ accountId: CODEX }).length > 0);
  await team.until('the Manager to be done', () => team.app.store.read.runningTurns({ accountId: CLAUDE }).length === 0);
  const [ofIdle, ofBusy] = [leaveFile(dataDir, 'claude', CLAUDE), leaveFile(dataDir, 'codex', CODEX)];

  const after = await team.browser.call('cleanStorage');
  expect(after).toMatchObject({ busy: false, measuredAt: expect.any(Number), lastCleanup: { freedBytes: expect.any(Number) } });
  expect(after.lastCleanup!.freedBytes).toBeGreaterThan(1000);
  expect(await team.browser.call('storage')).toEqual(after);

  expect(existsSync(worktree!)).toBe(false);
  expect(team.task(cancelled).worktree).toBeNull();
  expect(await team.git('show', `${branch}:by-hand.txt`)).toBe('Never committed');
  expect(await team.git('show', `${branch}:a.txt`)).toBe('Written by an agent');
  for (const [id, file] of [[waiting, 'a.txt'], [running, 'half.txt']] as const) expect(existsSync(path.join(team.task(id).worktree!, file))).toBe(true);
  expect([existsSync(ofIdle), existsSync(ofBusy)]).toEqual([false, true]);
  expect(team.task(running).state).toBe('running');
});

it('finishes what a crash has cut off while a folder was deleted', async () => {
  const team = await startTeam([manager(say('Fine')), worker(write('a.txt'), submit())]);
  bench = team;
  const id = await team.addTask();
  const { worktree, branch } = await team.inState(id, 'review');
  await team.browser.call('taskAction', { params: { id }, body: { action: 'cancel' } });
  renameSync(worktree!, asideOf(worktree!));

  expect((await team.browser.call('cleanStorage')).lastCleanup!.freedBytes).toBeGreaterThan(0);
  expect([existsSync(worktree!), existsSync(asideOf(worktree!)), team.task(id).worktree]).toEqual([false, false, null]);
  // Else Git would refuse to check out its branch anywhere else.
  expect(await team.git('worktree', 'list')).not.toContain(branch);
  expect(await team.git('show', `${branch}:a.txt`)).toBe('Written by an agent');
});

it('starts nobody above the limit, and goes on as soon as the limit is lifted', async () => {
  // So small a "GB" that the database alone is too much.
  bench = await startBench([{ name: 'answer', steps: [say('Here I am')] }], { delayScale: 0, overrides: { storage: { gbBytes: 1 } } });
  const { browser, app, projectId } = bench;
  await expect.poll(async () => (await browser.call('system')).resourceBlock?.text, { timeout: 30_000 }).toBe('No new work starts while the files of MINION take more than 20 GB');
  await bench.say('Hello');
  await waitFor('the reason', () => app.store.read.project(projectId)?.leadWait[0]?.code === 'resources');
  expect(bench.events('turn.started')).toEqual([]);

  await browser.call('updateSettings', { body: { diskLimitGb: null } });
  await waitFor('the turn', () => bench!.events('turn.ended').length > 0);
  expect((await browser.call('system')).resourceBlock).toBeNull();
  expect(await browser.call('storage')).toMatchObject({ limitBytes: null });
  await browser.call('updateSettings', { body: { diskLimitGb: 5 } });
  expect((await browser.call('system')).resourceBlock).toMatchObject({ code: 'resources', text: expect.stringContaining('5 GB') });
  expect((await browser.ask('updateSettings', { body: { diskLimitGb: 1 } })).status).toBe(400);
});

it('works in the demo, which cleans only its own folder', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'orc-demo-storage-'));
  const real = [leaveFile(dataDir, 'claude', 'demo-claude'), leaveFile(dataDir, 'claude', 'removed')];
  const app = await startApp({ port: 0, webPort: null, dataDir, demo: true, open: 'none', webDist: dataDir }, { platform: testPlatform(dataDir), log: () => {} });
  try {
    const browser = await pairLocal(app);
    const mine = leaveFile(path.join(dataDir, 'demo'), 'claude', 'demo-claude');
    // The first measurement may still be running, and then this is part of it.
    const { parts, lastCleanup } = await browser.call('cleanStorage');
    expect(lastCleanup).toMatchObject({ freedBytes: 1000 });
    expect(parts.find(({ kind }) => kind === 'database')!.bytes).toBeGreaterThan(0);
    expect([existsSync(mine), ...real.map(file => existsSync(file))]).toEqual([false, true, true]);
    const { projects } = await browser.call('listProjects');
    await browser.call('sendMessage', { params: { id: projects[0]!.id }, body: { idempotencyKey: newKey(), to: 'lead', body: 'Hello', mode: 'queue' } });
    await waitFor('a turn', () => app.store.read.events(0, 1000).some(({ type }) => type === 'turn.started'));
  } finally {
    await app.stop();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
