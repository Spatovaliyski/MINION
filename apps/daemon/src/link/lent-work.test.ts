import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes, type LentWork } from '@orc/contracts';
import { eventually, everythingStored, stopComputers, type Computer } from './testing/link-bench.ts';
import { inState, startCheckers, submit } from './testing/check-bench.ts';
import { share } from './testing/share-bench.ts';
import { addTask, hang, jobsHere, startWorkers, submitted, taskOf, turnsOn, workOn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const shown = (helper: Computer) => helper.browser.call('listLentWork');
const pageOf = (helper: Computer, { machineId, jobId }: Pick<LentWork, 'machineId' | 'jobId'>, after = 0) => helper.browser.call('getLentWork', { params: { id: machineId, jobId }, query: { after } });
const runs = (helper: Computer, state: LentWork['state'] = 'working') => eventually(`work that is ${state}`, async () => (await shown(helper)).running.find(work => work.state === state));
const isGone = async (helper: Computer): Promise<boolean> => (({ running, ended }) => running.length + ended.length === 0)(await shown(helper));

describe('the page of a helper', () => {
  it('shows a task of the main while it runs, with what its agent does, and afterwards how it ended', async () => {
    const { pc, mac, project, pcId } = await startWorkers();
    expect(await shown(mac)).toEqual({ running: [], ended: [] });
    mac.scripts.push(
      workOn('Write it', { type: 'text', text: 'On it' }, { type: 'tool', name: 'Read', summary: 'Looks around' }, { type: 'todo', steps: [{ text: 'Look', state: 'done' }] }, {
        type: 'approval', title: 'Fetch a package', detail: { kind: 'command', command: 'fetch', cwd: '/' }, allowed: [{ type: 'write', path: 'made.txt', content: 'x' }, submitted, { type: 'done', text: 'Finished' }],
      }),
    );
    const id = addTask(pc, project.id, 'Write it');
    const waiting = await runs(mac, 'waiting');
    expect(waiting).toMatchObject({
      machineId: pcId, givenBy: 'PC', project: pc.app.store.read.project(project.id)!.name, title: 'Write it', role: 'developer', kind: 'change', waitsFor: 'Fetch a package',
      account: { alias: 'Account of Mac', provider: 'claude' }, endedAt: null, end: null,
    });
    const page = await pageOf(mac, waiting);
    expect(page).toMatchObject({ isCut: false, turn: { kind: 'turn', state: 'running' }, todo: { steps: [{ text: 'Look', state: 'done' }] } });
    expect(page.steps).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'text', text: 'On it', final: true }), expect.objectContaining({ kind: 'tool', summary: 'Looks around', status: 'ok' })]));
    // The same again for a page that is loaded anew, and nothing for one that has it.
    expect((await pageOf(mac, waiting)).steps).toEqual(page.steps);
    expect((await pageOf(mac, waiting, page.revision)).steps).toEqual([]);

    const request = await eventually('the request', async () => pc.app.store.read.pendingApprovals({ taskId: id })[0]);
    await pc.browser.call('decideApproval', { params: { id: request.id }, body: { decision: 'allow' } });
    await inState(pc, id, 'verifying', 'review');
    const ended = await eventually('its end', async () => (await shown(mac)).ended[0]);
    expect(ended).toMatchObject({ jobId: waiting.jobId, state: 'ended', end: 'done' });
    expect((await shown(mac)).running).toEqual([]);
    expect((await pageOf(mac, ended)).turn).toMatchObject({ state: 'ok' });
    // The main shows its own work where it always did.
    expect(await shown(pc)).toEqual({ running: [], ended: [] });
  });

  it('shows a check with its name while it runs', async () => {
    const { pc, mac, project, notes, pcId, helperJobs } = await startCheckers();
    notes.hold('typecheck');
    const { id } = submit(pc, project);
    const check = await runs(mac, 'checking');
    expect(check).toMatchObject({ machineId: pcId, givenBy: 'PC', kind: 'check', title: null, role: null, account: null });
    expect(check.checks[0]).toEqual({ name: 'typecheck', status: 'running' });
    expect(await pageOf(mac, check)).toMatchObject({ turn: null, steps: [], todo: null });
    notes.letGo('typecheck');
    await inState(pc, id, 'review');
    await eventually('the jobs to be over', async () => helperJobs().length === 0);
    const { running, ended } = await shown(mac);
    expect(running).toEqual([]);
    expect(ended.find(({ jobId }) => jobId === check.jobId)).toMatchObject({ end: 'done', checks: check.checks.map(({ name }) => ({ name, status: 'passed' })) });
  });

  it('is only to look at: the helper can not answer, stop or change the work', async () => {
    const { pc, mac, project, macId } = await startWorkers();
    mac.scripts.push(workOn('Mine', { type: 'approval', title: 'Ask', detail: { kind: 'command', command: 'x', cwd: '/' } }, ...hang));
    const id = addTask(pc, project.id, 'Mine');
    const work = await runs(mac, 'waiting');
    const before = await pageOf(mac, work);
    const request = await eventually('the request', async () => pc.app.store.read.pendingApprovals({ taskId: id })[0]);
    const session = pc.app.store.read.sessionViews({ projectId: project.id, archived: false }).find(({ taskId }) => taskId === id)!;

    const refused = [];
    for (const nth of [id, work.jobId]) {
      for (const body of [{ action: 'cancel' }, { action: 'request_changes', message: 'Stop' }] as const) refused.push(await mac.browser.ask('taskAction', { params: { id: nth }, body }));
      refused.push(await mac.browser.ask('updateTask', { params: { id: nth }, body: { priority: 5 } }));
      refused.push(await mac.browser.ask('interruptSession', { params: { id: nth } }));
      refused.push(await mac.browser.ask('decideApproval', { params: { id: nth }, body: { decision: 'allow' } }));
    }
    refused.push(await mac.browser.ask('decideApproval', { params: { id: request.id }, body: { decision: 'allow' } }));
    refused.push(await mac.browser.ask('interruptSession', { params: { id: session.id } }));
    refused.push(await mac.browser.ask('sendMessage', { params: { id: project.id }, body: { idempotencyKey: 'a-key-that-is-long-enough', to: `task:${id}`, body: 'Stop', mode: 'interrupt' } }));
    expect(new Set(refused.map(({ status }) => status))).toEqual(new Set([404]));
    // And what shows it does nothing else.
    const own = Object.values(routes).filter(({ path }) => path.startsWith('/api/lent-work'));
    expect(own.map(({ method, access }) => [method, access])).toEqual([['GET', 'device'], ['GET', 'device']]);

    expect(pc.app.store.read.pendingApprovals({ taskId: id })).toHaveLength(1);
    expect(taskOf(pc, id)).toMatchObject({ state: 'running', machineId: macId });
    expect(await pageOf(mac, work)).toMatchObject({ work: { state: 'waiting' }, steps: before.steps });
  });

  it('keeps the steps out of the database and the log, and forgets them with a restart', async () => {
    const { pc, mac, project } = await startWorkers();
    mac.scripts.push(workOn('Secretive title', { type: 'text', text: 'Words of the agent' }, { type: 'tool', name: 'Read', summary: 'Summary of the tool' }, { type: 'todo', steps: [{ text: 'Step of the list', state: 'open' }] }, ...hang));
    addTask(pc, project.id, 'Secretive title');
    const work = await runs(mac);
    await eventually('the last step', async () => (await pageOf(mac, work)).steps.some(step => step.kind === 'text' && step.text === 'Ready'));
    const kept = everythingStored(mac) + mac.log.join('\n');
    for (const said of ['Secretive title', 'Words of the agent', 'Summary of the tool', 'Step of the list']) expect(kept).not.toContain(said);
    await mac.restart();
    await eventually('the old work to be unknown', async () => (await mac.browser.ask('getLentWork', { params: { id: work.machineId, jobId: work.jobId } })).status === 404);
  });

  it.each(['the task is over', 'the project is no longer shared', 'the link ends here', 'the link ends there'])('forgets it when %s', async how => {
    const { pc, mac, project, pcId, macId } = await startWorkers();
    mac.scripts.push(workOn('Mine', ...hang));
    const id = addTask(pc, project.id, 'Mine');
    const work = await runs(mac);
    if (how === 'the task is over') await pc.browser.call('taskAction', { params: { id }, body: { action: 'cancel' } });
    if (how === 'the project is no longer shared') await share(pc, [], project.id);
    if (how === 'the link ends here') await mac.browser.call('unlinkMachine', { params: { id: pcId } });
    if (how === 'the link ends there') await pc.browser.call('unlinkMachine', { params: { id: macId } });
    await eventually('it to be forgotten', () => isGone(mac));
    expect((await mac.browser.ask('getLentWork', { params: { id: work.machineId, jobId: work.jobId } })).status).toBe(404);
  });

  it('shows a title only as plain text that fits', async () => {
    const { pc, mac, project } = await startWorkers();
    const title = `<img src=x onerror=alert(1)>\u202e\u0007\nNext ${'x'.repeat(500)}`;
    mac.scripts.push({ name: 'any', steps: hang });
    addTask(pc, project.id, title);
    const work = await runs(mac);
    expect(work.title).toBe(`<img src=x onerror=alert(1)> Next ${'x'.repeat(500)}`.slice(0, 200));
    expect(turnsOn(mac)).toHaveLength(1);
    expect(jobsHere(mac)).toHaveLength(1);
  });
});
