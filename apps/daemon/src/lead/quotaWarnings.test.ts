import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '../testing/bench.ts';
import { emitQuota } from '../testing/quota.ts';
import { CLAUDE, CODEX, manager, say, startTeam, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

it('tells the Managers concerned once per window that an account is filling up', async () => {
  bench = await startTeam([manager(say('Fine'))]);
  const idleProject = await bench.addProject('idle');
  await bench.browser.call('createHold', { body: { kind: 'owner_paused', projectId: bench.projectId } });
  await bench.addTask();
  const { store } = bench.app;
  const warnings = () => bench.events('message.created').flatMap(event => (event.type === 'message.created' && /^The account \w+ has used/.test(event.payload.message.body) ? [event.payload.message] : []));

  const resetsAt = Date.now() + 3 * 3_600_000;
  emitQuota(store, CODEX, 79, resetsAt);
  emitQuota(store, CODEX, 81, resetsAt);
  await waitFor('the warning', () => warnings().length === 1);
  emitQuota(store, CODEX, 88, resetsAt + 5000);
  emitQuota(store, CLAUDE, 50, resetsAt);
  expect(warnings()).toMatchObject([{ projectId: bench.projectId, recipient: 'lead', sender: 'system', body: expect.stringContaining('The account Codex has used 81 % of its 5h limit') }]);
  expect(warnings().some(message => message.projectId === idleProject.projectId)).toBe(false);
  // The next window is news again.
  emitQuota(store, CODEX, 85, resetsAt + 5 * 3_600_000);
  await waitFor('the next warning', () => warnings().length === 2);
  // The Manager can do nothing about it, so it reads both with its next turn.
  expect(store.read.pendingMessages(bench.projectId, 'lead').map(({ wakes }) => wakes)).toEqual([false, false]);
  expect(bench.fakes.claude.turns).toEqual([]);
});
