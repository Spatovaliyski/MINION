import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '../testing/bench.ts';
import { idle, manager, startTeam, worker, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const indexed = async () => {
  const head = await bench.git('rev-parse', 'HEAD');
  await waitFor('the index', () => {
    const { state, sha } = bench.app.store.read.brainStatus(bench.projectId);
    return state === 'ready' && sha === head.trim();
  });
};

it('tells new sessions about the project and lets the agents search it', async () => {
  bench = await startTeam([manager(...idle), worker(...idle)]);
  await indexed();
  await bench.commit({ 'opening-hours.ts': 'export const openingHours = () => 9;\n' });
  // Asked for by the owner. Otherwise a new commit is noticed when a session starts, or within a minute of use.
  await bench.browser.call('reindex', { params: { id: bench.projectId } });
  await indexed();

  await bench.say('When do we open?');
  const taskId = await bench.addTask({ title: 'Change the openingHours' });
  const { read } = bench.app.store;
  const [lead, own] = await waitFor('both agents', () => {
    const sessions = [read.openLeadSession(bench.projectId), read.openTaskSession(taskId)];
    return sessions.every(session => session && read.runningTurn(session.id) && bench.events('turn.text').some(event => event.sessionId === session.id)) && sessions.map(session => session!.id);
  });

  expect(bench.prompts()).toHaveLength(2);
  for (const prompt of bench.prompts()) {
    expect(prompt).toContain('# Project: ');
    expect(prompt).not.toContain('not indexed yet');
  }
  for (const id of [lead!, own!]) {
    const { ok, value } = await bench.call(id, 'search_project', { query: 'openingHours' });
    expect(ok).toBe(true);
    expect(value.files[0]).toEqual({ path: 'opening-hours.ts', matches: ['1: openingHours'] });
  }
  expect((await bench.call(own!, 'search_project', { query: 'zebra' })).value).toEqual({ files: [], note: expect.stringContaining('Your own changes are not in this index') });
});
