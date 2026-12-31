import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildUrl, LOCAL_HOST_NAME, toolNames, type Id } from '@orc/contracts';
import { send, waitFor, type RawRequest } from '../testing/bench.ts';
import { CLAUDE, idle, manager, say, startTeam, worker, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench | null = null;
afterEach(async () => {
  await bench?.stop();
  bench = null;
});

/** Asks for the same command in its own worktree, says how it went and stays at work. */
const runsTests = worker({
  type: 'next',
  steps: ({ request }) => [
    {
      type: 'approval',
      title: 'Run the tests',
      detail: { kind: 'command', command: 'npm test', cwd: path.join(request.cwd, '.'), shell: 'bash' },
      allowed: [say('It ran'), ...idle],
      denied: [say('It did not run'), ...idle],
    },
  ],
});

const pending = (one: TeamBench, id: Id) => one.app.store.read.pendingApprovals({ taskId: id })[0];
const said = (one: TeamBench, id: Id, text: string) =>
  one.events('turn.text').some(event => event.type === 'turn.text' && event.payload.text === text && one.app.store.read.session(event.sessionId!)?.taskId === id);
const stopTask = (one: TeamBench, id: Id) => one.browser.call('taskAction', { params: { id }, body: { action: 'cancel' } });

it('a command the owner always allows runs in later tasks, also after a restart, until its rule is deleted', async () => {
  bench = await startTeam([manager(say('Waiting')), runsTests], { bindings: { backend: [CLAUDE] } });
  const one = bench;
  let token = '';
  const { run } = one.fakes.claude;
  one.fakes.claude.run = (request, approve) => {
    token = request.mcp!.token;
    return run(request, approve);
  };
  const rules = async () => (await one.browser.call('listCommandRules', { params: { id: one.projectId } })).rules;

  const first = await one.addTask();
  const approval = await one.until('the request', () => pending(one, first));
  expect(approval.detail).toMatchObject({ command: 'npm test', canRemember: true });
  expect(await rules()).toEqual([]);

  // An agent has a token of its own, but no way to use it for this.
  const { port } = one.app;
  expect(token).not.toBe('');
  const host = `${LOCAL_HOST_NAME}:${port}`;
  const change = { host, origin: `http://${host}` };
  const proofs: Partial<RawRequest>[] = [{ cookie: token }, { headers: { authorization: `Bearer ${token}` } }];
  for (const proof of proofs) {
    const decision = { method: 'POST', path: buildUrl('decideApproval', { params: { id: approval.id } }), body: { decision: 'allow', remember: true } };
    expect((await send(port, { ...change, ...decision, ...proof })).status).toBe(401);
    expect((await send(port, { host, path: buildUrl('listCommandRules', { params: { id: one.projectId } }), ...proof })).status).toBe(401);
    expect((await send(port, { ...change, method: 'DELETE', path: buildUrl('deleteCommandRule', { params: { id: 'x' } }), ...proof })).status).toBe(401);
  }
  expect(toolNames.filter(name => /approval|allow|permission|command|rule/.test(name))).toEqual([]);
  expect(await rules()).toEqual([]);

  expect((await one.browser.ask('decideApproval', { params: { id: approval.id }, body: { decision: 'deny', remember: true } })).status).toBe(400);
  await one.browser.call('decideApproval', { params: { id: approval.id }, body: { decision: 'allow', remember: true } });
  expect(await rules()).toMatchObject([{ projectId: one.projectId, shell: 'bash', folder: '', command: 'npm test' }]);
  await waitFor('the first', () => said(one, first, 'It ran'));
  await stopTask(one, first);

  await one.restart();
  const second = await one.addTask();
  await one.until('the second', () => said(one, second, 'It ran'));
  expect(one.events('approval.created')).toHaveLength(1);
  await stopTask(one, second);

  const [rule] = await rules();
  await one.browser.call('deleteCommandRule', { params: { id: rule!.id } });
  expect(await rules()).toEqual([]);
  const third = await one.addTask();
  await one.until('the next request', () => pending(one, third));
  expect((await one.browser.ask('deleteCommandRule', { params: { id: rule!.id } })).status).toBe(404);
  expect((await one.browser.ask('listCommandRules', { params: { id: 'nope' } })).status).toBe(404);
});
