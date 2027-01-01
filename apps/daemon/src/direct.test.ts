import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTO_MODEL, DIRECT_ROLE, LEAD_ROLE, type RoleInput } from '@orc/contracts';
import { demoScripts, type FakeScript, type FakeStep } from '@orc/provider-fake';
import { newKey } from './testing/bench.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, worker, write, type TeamBench, type TeamOptions } from './testing/team-bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});
const start = async (scripts: FakeScript[], options?: TeamOptions) => (bench = await startTeam(scripts, options));

const direct = (...steps: FakeStep[]): FakeScript => ({ name: 'direct', match: { role: 'direct' }, steps });
const project = () => ({ params: { id: bench.projectId } });
const agent = () => ({ params: { id: bench.projectId, name: DIRECT_ROLE } });
const choose = (mode: 'team' | 'direct') => bench.browser.call('updateProject', { ...project(), body: { mode } });
const letter = (to: string, body: string) => ({ ...project(), body: { idempotencyKey: newKey(), to: to as 'lead', body, mode: 'queue' as const } });
const ask = (body: string) => bench.browser.call('sendMessage', letter(`role:${DIRECT_ROLE}`, body));
const chat = () => bench.app.store.read.openRoleSession(bench.projectId, DIRECT_ROLE);
const endedTurns = (count: number) => bench.until(`${count} ended turns`, () => bench.events('turn.ended').length >= count);
const requests = () => [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].map(turn => turn.request);
/** Saves the backend role as it is, but for this. */
const change = (patch: Partial<RoleInput>) => {
  const { projectId: _project, name, ...role } = bench.app.store.read.role(bench.projectId, 'backend')!;
  return bench.browser.call('saveRole', { params: { id: bench.projectId, name }, body: { ...role, ...patch } });
};

describe('an agent without a team', () => {
  it('starts with the accounts of the Manager, and is no member of the team', async () => {
    await start([]);
    await bench.bind(LEAD_ROLE, [[CLAUDE, AUTO_MODEL, 'high'], [CODEX, 'gpt-5.5']]);
    expect((await bench.browser.call('snapshot', project())).direct).toBeNull();
    expect(await choose('direct')).toMatchObject({ mode: 'direct' });

    const snapshot = await bench.browser.call('snapshot', project());
    expect(snapshot.direct).toMatchObject({ name: DIRECT_ROLE, active: true, bindings: [{ accountId: CLAUDE, model: null, effort: 'high' }, { accountId: CODEX, model: 'gpt-5.5' }] });
    expect(snapshot.roles.map(({ name }) => name)).not.toContain(DIRECT_ROLE);
    expect(bench.events('roles.updated').at(-1)).toMatchObject({ payload: { direct: { name: DIRECT_ROLE } } });
    expect((await bench.browser.ask('createTask', { ...project(), body: { title: 'T', brief: 'B', acceptance: 'A', role: DIRECT_ROLE, dependsOn: [] } })).status).toBeGreaterThanOrEqual(400);
    expect((await bench.browser.ask('deleteRole', agent())).json.error.code).toBe('conflict');

    // Its own choice of accounts outlives a look at the team.
    await bench.browser.call('saveRole', { ...agent(), body: { title: 'Other', access: 'read', instructions: '', active: false, bindings: [{ accountId: CODEX, rank: 0, model: null, effort: 'high' }] } });
    await choose('team');
    await choose('direct');
    expect(bench.app.store.read.role(bench.projectId, DIRECT_ROLE)).toMatchObject({ title: 'Agent', access: 'write', active: true, bindings: [{ accountId: CODEX, effort: 'high' }] });
  });

  it('changes the folder of the project itself, and hears the owner in their own words', async () => {
    await start([direct(write('hello.txt', 'Hi\n'), say('Done'))]);
    await choose('direct');
    await ask('Say hello');
    await endedTurns(1);

    expect(await readFile(path.join(bench.repo, 'hello.txt'), 'utf8')).toBe('Hi\n');
    expect(await bench.git('status', '--porcelain')).toContain('hello.txt');
    expect(bench.tasks()).toEqual([]);
    const [first] = requests();
    expect(first).toMatchObject({ access: 'write', isDirect: true, prompt: expect.stringMatching(/(^|\n)Say hello$/) });

    await ask('And now?');
    await endedTurns(2);
    expect(requests().at(-1)).toMatchObject({ prompt: 'And now?', resumeRef: chat()?.providerRef });
  });

  it('asks as the approval mode of the project says', async () => {
    await start([direct(say('Done'))]);
    await choose('direct');
    for (const [index, mode] of (['ask', 'auto', 'full'] as const).entries()) {
      await bench.browser.call('setApprovalMode', { ...project(), body: { mode } });
      await ask(`Go on ${index}`);
      await endedTurns(index + 1);
    }
    expect(requests().map(({ access, isAutoReviewed = false }) => [access, isAutoReviewed])).toEqual([['write', false], ['write', true], ['full', false]]);
  });

  it('knows nothing of the chat before a new one', async () => {
    await start([direct(say('Noted'))]);
    await choose('direct');
    await ask('Remember the door');
    await endedTurns(1);
    await bench.browser.call('newRoleSession', agent());
    expect(chat()).toBeNull();
    await ask('Hello');
    await endedTurns(2);
    expect(requests().at(-1)?.prompt).not.toContain('Remember the door');
  });

  it('has a simulated one in the demo', async () => {
    await start(demoScripts());
    await choose('direct');
    await ask('Add a page');
    await endedTurns(1);
    expect(await readFile(path.join(bench.repo, 'notes/add-a-page.md'), 'utf8')).toBe('# Add a page\n\nAdd a page\n');
  });
});

describe('a member that is switched off', () => {
  it('starts nothing and gets nothing until it is on again, and the Manager hears of it', async () => {
    await start([manager(say('Fine')), worker(say('Working'))]);
    await bench.say('Hello');
    await endedTurns(1);
    await change({ active: false });

    expect((await bench.browser.ask('sendMessage', letter('role:backend', 'Hi'))).json.error.code).toBe('conflict');
    expect((await bench.browser.ask('createTask', { ...project(), body: { title: 'T', brief: 'B', acceptance: 'A', role: 'backend', dependsOn: [] } })).status).toBeGreaterThanOrEqual(400);
    await bench.say('Who is there?');
    await endedTurns(2);
    expect(requests().at(-1)?.prompt).toMatch(/switched off the role "Backend" \(backend\)/);

    // Back and forth before the Manager's next turn: there is nothing to tell.
    await change({ active: true });
    await change({ active: false });
    await change({ active: true });
    await change({ active: false });
    await bench.say('And now?');
    await endedTurns(3);
    expect(requests().at(-1)?.prompt).not.toContain('switched');
  });

  it('keeps its tasks, which go on when it is on again', async () => {
    await start([worker(...idle)]);
    await bench.bind('backend', []);
    const id = await bench.addTask();
    await change({ active: false, bindings: [{ accountId: CODEX, rank: 0, model: null }] });
    await bench.until('the reason', () => bench.app.store.read.taskView(id)?.wait.some(({ code }) => code === 'role_off'));
    await change({ active: true });
    await bench.inState(id, 'running');
    // A turn that runs goes on to its end.
    await change({ active: false });
    expect(bench.task(id).state).toBe('running');
  });

  it('is never the Manager', async () => {
    await start([]);
    const { projectId: _project, name, ...lead } = bench.app.store.read.role(bench.projectId, LEAD_ROLE)!;
    expect((await bench.browser.ask('saveRole', { params: { id: bench.projectId, name }, body: { ...lead, active: false } })).status).toBeGreaterThanOrEqual(400);
  });
});
