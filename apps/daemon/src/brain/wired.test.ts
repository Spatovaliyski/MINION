import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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
    expect(value.found).toContain('## opening-hours.ts\n1\texport const openingHours = () => 9;');
  }
  expect((await bench.call(own!, 'search_project', { query: 'zebra' })).value).toEqual({ files: [], note: expect.stringContaining('No path, symbol or heading has these words') });
});

const KEY = `sk-ant-${'a1b2'.repeat(8)}`;

it('answers each agent with the code of its own folder, and with nothing that it may not see', async () => {
  bench = await startTeam([manager(...idle), worker(...idle)]);
  await bench.commit({ 'hours.ts': 'export const openingHours = () => 9;\n', 'gone.ts': 'export const goneSoon = 1;\n', 'credentials.json': '{"hunterOne":1}' });
  await bench.browser.call('reindex', { params: { id: bench.projectId } });
  await indexed();
  await bench.say('When do we open?');
  const taskId = await bench.addTask({ title: 'Change the openingHours' });
  const { read } = bench.app.store;
  const [lead, own] = await waitFor('both agents', () => {
    const sessions = [read.openLeadSession(bench.projectId), read.openTaskSession(taskId)];
    return sessions.every(session => session && read.runningTurn(session.id) && bench.events('turn.text').some(event => event.sessionId === session.id)) && sessions.map(session => session!.id);
  });
  const ask = async (id: string, query: string): Promise<string> => JSON.stringify((await bench.call(id, 'search_project', { query })).value);

  const dir = bench.task(taskId).worktree!;
  const put = (folder: string, name: string, text: string) => {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  };
  put(dir, 'hours.ts', `// one line more\nexport const openingHours = () => '${KEY}';\n`);
  put(dir, 'src/holidays.ts', 'export const holidayList = () => openingHours();\n');
  put(dir, '.env', 'hunterTwo=1\n');
  rmSync(path.join(dir, 'gone.ts'));
  const outside = path.join(bench.dir, 'outside');
  put(outside, 'private.ts', 'export const hunterThree = 1;\n');
  symlinkSync(outside, path.join(dir, 'ext'), 'junction');
  const status = await bench.git('-C', dir, 'status', '--porcelain');

  // Changed, with the numbers of now and without the key, and new without a commit.
  expect(await ask(own!, 'openingHours')).toContain("2\\texport const openingHours = () => '[redacted]';");
  expect(await ask(own!, 'holidayList')).toContain('## src/holidays.ts\\n1\\texport const holidayList');
  expect(await ask(own!, 'goneSoon')).not.toContain('gone.ts');
  for (const query of ['hunterOne hunterTwo hunterThree', 'credentials.json', '.env', 'private.ts', 'ext/private.ts']) expect([query, /hunter(One|Two|Three)"?[:=]/.test(await ask(own!, query))]).toEqual([query, false]);
  expect(await ask(own!, 'hunterThree')).not.toContain('private.ts');
  expect(await bench.git('-C', dir, 'status', '--porcelain')).toBe(status);

  // The Manager looks at the project itself.
  expect(await ask(lead!, 'openingHours')).toContain('1\\texport const openingHours = () => 9;');
  expect(await ask(lead!, 'holidayList')).not.toContain('src/holidays.ts');
  expect(await ask(lead!, 'goneSoon')).toContain('gone.ts');
  rmSync(path.join(dir, 'ext'), { recursive: true });
});
