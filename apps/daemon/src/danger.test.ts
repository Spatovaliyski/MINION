import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIRECT_ROLE } from '@orc/contracts';
import type { FakeStep } from '@orc/provider-fake';
import { newKey } from './testing/bench.ts';
import { CLAUDE, CODEX, idle, manager, say, startTeam, submit, worker, type TeamBench } from './testing/team-bench.ts';

/* The simulated agents only ask whether they may run these. Nothing in here runs one, and nothing may be added that does. */

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const wants = (command: string): FakeStep => ({
  type: 'approval', title: 'Run a command', detail: { kind: 'command', command, cwd: null, shell: 'bash' }, allowed: [say(`Ran ${command}`)], denied: [say('Went on without it')],
});
const open = () => bench.app.store.read.pendingApprovals({});
const next = () => bench.until('a request', () => open()[0]);
const decide = (id: string, decision: 'allow' | 'deny') => bench.browser.call('decideApproval', { params: { id }, body: { decision } });
const mode = (mode: 'ask' | 'auto' | 'full') => bench.browser.call('setApprovalMode', { params: { id: bench.projectId }, body: { mode } });
const texts = () => bench.events('turn.text').map(({ payload }) => (payload as { text: string }).text);

describe('a dangerous command', () => {
  it.each([
    ['full', CLAUDE], ['full', CODEX], ['auto', CLAUDE], ['ask', CODEX],
  ] as const)('waits for the owner with the approval mode %s, on %s', async (approvals, account) => {
    bench = await startTeam([worker(wants('pnpm test'), wants('git branch -D main'), wants('rm -rf "$SOMEWHERE"'), submit()), manager(...idle)], { bindings: { backend: [account] } });
    await mode(approvals);
    const taskId = await bench.addTask();
    if (approvals === 'ask') await decide((await next()).id, 'allow');

    const branch = await next();
    expect(branch).toMatchObject({ taskId, detail: { command: 'git branch -D main', canRemember: false, danger: { isCertain: true, why: 'branch', target: 'main' } } });
    // Asked, and not run.
    expect(texts()).not.toContain('Ran git branch -D main');
    await decide(branch.id, 'deny');
    const unclear = await bench.until('the second', () => open().find(({ id }) => id !== branch.id));
    expect(unclear.detail).toMatchObject({ danger: { isCertain: false, why: 'unknown_target' }, canRemember: false });
    await decide(unclear.id, 'allow');
    await bench.until('the end', () => bench.events('turn.ended').length > 0);
    expect(texts().filter(text => /^(Ran|Went)/.test(text))).toEqual(['Ran pnpm test', 'Went on without it', 'Ran rm -rf "$SOMEWHERE"']);
  });

  it('tried again and again ends the turn, and the task waits for the owner', async () => {
    bench = await startTeam([worker(wants('git branch -D main'), wants('rm -rf ~/Documents'), wants('git push --force'), submit()), manager(...idle)]);
    await mode('full');
    const id = await bench.addTask();
    for (let tries = 0; tries < 2; tries += 1) await decide((await next()).id, 'deny');
    const task = await bench.inState(id, 'needs_owner');
    expect(task.lastError).toMatch(/tried 3 dangerous commands in one turn.*The last one: git push --force$/);
    expect(open()).toEqual([]);
    expect(bench.events('approval.created')).toHaveLength(2);
    expect(bench.events('turn.ended').filter(({ payload }) => (payload as { outcome: string }).outcome === 'interrupted')).toHaveLength(1);

    // The Manager is told and not woken, and can't have it go on either.
    expect(bench.app.store.read.pendingMessages(bench.projectId, 'lead').filter(({ wakes }) => wakes)).toEqual([]);
    await bench.say('Go');
    const session = await bench.until('the Manager', () => {
      const lead = bench.app.store.read.openLeadSession(bench.projectId);
      return lead && bench.app.store.read.runningTurn(lead.id) ? lead.id : null;
    });
    expect(await bench.call(session, 'request_changes', { taskId: id, feedback: 'Try again' })).toMatchObject({ ok: false, value: expect.stringContaining('Only the owner') });
    expect(bench.task(id).state).toBe('needs_owner');
  });
});

describe('the agent without a team', () => {
  const ask = (body: string) => bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: `role:${DIRECT_ROLE}`, body, mode: 'queue' } });
  const start = async (...steps: FakeStep[]) => {
    bench = await startTeam([{ name: 'direct', match: { role: 'direct' }, steps }]);
    await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mode: 'direct' } });
    await mode('full');
    await ask('Go on');
  };

  it('gets a usual question for a push, and a warning for one that throws away work', async () => {
    await start(wants('git commit -m "x"'), wants('git push'), wants('git push --force'), say('Done'));
    const push = await next();
    expect(push.detail).toMatchObject({ command: 'git push', danger: { isCertain: false, why: 'push' } });
    await decide(push.id, 'allow');
    const forced = await bench.until('the second', () => open().find(({ id }) => id !== push.id));
    expect(forced.detail).toMatchObject({ danger: { isCertain: true, why: 'force_push' } });
  });

  it('is stopped after several, and stays so until the owner writes again', async () => {
    await start(wants('rm -rf .git'), wants('rm -rf ~'), wants('git reset --hard'), say('Done'));
    for (let tries = 0; tries < 2; tries += 1) await decide((await next()).id, 'deny');
    const paused = () => bench.app.store.read.roleChat(bench.projectId, DIRECT_ROLE).pausedReason;
    expect(await bench.until('the pause', paused)).toMatch(/tried 3 dangerous commands/);
    await ask('Leave that alone and go on');
    await bench.until('the next turn', () => bench.events('turn.started').length === 2);
  });
});
