import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate as turnOfTheLoop } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Danger, DeviceKind, Id, OrcError, Store, TurnAccess, TurnApprovalDetail } from '@orc/contracts';
import { openStore } from '@orc/db';
import type { Core } from '../core.ts';
import type { Visitor } from '../http/routes.ts';
import { testPlatform } from '../testing/bench.ts';
import { createApprovals, type Approvals } from './approvals.ts';

type Command = Extract<TurnApprovalDetail, { kind: 'command' }>;

let dir: string;
let store: Store;
let approvals: Approvals;
let ids = 0;

/** The worktree of a task. */
const folderOf = (turnId: Id): string => path.join(dir, turnId);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orc-approvals-'));
  store = openStore(path.join(dir, 'minion.db'));
  const core: Core = { store, platform: testPlatform(dir), clock: Date.now, newId: () => `id-${++ids}`, log: () => {}, dataDir: dir };
  approvals = createApprovals(core);
  store.tx(w => {
    const createdAt = Date.now();
    w.createAccount({ id: 'a', alias: 'A', provider: 'claude', auth: 'subscription', homeDir: dir, sandbox: 'not_applicable', createdAt });
    // Turns are named after their project: p1-one and p1-two work in the same one.
    for (const projectId of ['p1', 'p2']) {
      w.createProject({ id: projectId, name: projectId, rootPath: path.join(dir, projectId), baseBranch: 'main', config: { found: false, gates: [], hash: null, error: null }, createdAt });
      w.saveRole(projectId, 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [] });
      for (const turnId of [`${projectId}-one`, `${projectId}-two`]) {
        w.createTask({ id: `task-${turnId}`, projectId, role: 'coder', title: turnId, brief: 'x', acceptance: 'x', createdAt });
        w.createSession({ id: `session-${turnId}`, projectId, taskId: `task-${turnId}`, role: 'coder', accountId: 'a', title: turnId, createdAt });
        w.startTurn({ id: turnId, sessionId: `session-${turnId}`, prompt: 'x', startedAt: createdAt, messageIds: [] });
        mkdirSync(path.join(dir, turnId, 'src'), { recursive: true });
      }
    }
  });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Asking {
  access?: TurnAccess;
  signal?: AbortSignal;
  stop?(reason: string): void;
}
const ask = (turnId: Id, detail: Partial<Command> = {}, { access = 'write', signal = new AbortController().signal, stop = () => {} }: Asking = {}) =>
  approvals.request(
    { turnId, taskId: `task-${turnId}`, session: { id: `session-${turnId}`, projectId: turnId.slice(0, 2) }, access, cwd: folderOf(turnId), signal, stop },
    { turnId, title: 'Run it', detail: { kind: 'command', command: 'npm test', cwd: folderOf(turnId), shell: 'bash', ...detail }, signal: new AbortController().signal },
  );

const openIds = (): Id[] => store.read.pendingApprovals({}).map(({ id }) => id);
const lastOpen = () => store.read.pendingApprovals({}).at(-1)!;
/** Whether the owner is asked. Leaves nothing open. */
const asks = async (...given: Parameters<typeof ask>): Promise<boolean> => {
  const before = openIds();
  const answer = ask(...given);
  const id = openIds().find(open => !before.includes(open));
  if (id !== undefined) decide(id, { decision: 'deny' });
  expect(await answer).toBe(id === undefined ? 'allow' : 'deny');
  return id !== undefined;
};

const visitor = (kind: DeviceKind, arrivedAt: DeviceKind): Visitor => ({
  arrivedAt,
  door: arrivedAt === 'local' ? 'pc' : 'phone',
  address: '127.0.0.1',
  host: 'x',
  isHostAllowed: () => true,
  device: { id: 'd', name: 'D', kind, tokenHash: 'h', createdAt: 0, lastSeenAt: 0, revokedAt: null },
  token: null,
  setToken: () => {},
});
const pc = visitor('local', 'local');
const decide = (id: Id, body: { decision: 'allow' | 'deny'; remember?: true }, from = pc) => approvals.handlers.decideApproval!({ params: { id }, body } as never, from);
const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as OrcError).code;
  }
  return 'accepted';
};
const remember = async (turnId: Id, detail: Partial<Command> = {}): Promise<void> => {
  const answer = ask(turnId, detail);
  decide(lastOpen().id, { decision: 'allow', remember: true });
  expect(await answer).toBe('allow');
};

describe('a remembered command', () => {
  it('runs without asking in every task of its project, and only exactly like that', async () => {
    await remember('p1-one');
    expect(store.read.commandRules('p1')).toMatchObject([{ projectId: 'p1', shell: 'bash', folder: '', command: 'npm test' }]);

    expect(await asks('p1-one')).toBe(false);
    expect(await asks('p1-two')).toBe(false);
    for (const command of ['npm  test', 'npm test ', 'NPM test', 'npm test && rm x', 'npm']) expect(await asks('p1-one', { command }), command).toBe(true);
    expect(await asks('p1-one', { shell: 'powershell' })).toBe(true);
    expect(await asks('p1-one', { shell: undefined })).toBe(true);
    expect(await asks('p1-one', { cwd: path.join(folderOf('p1-one'), 'src') })).toBe(true);
    expect(await asks('p2-one')).toBe(true);
  });

  it('is kept with its place in the working folder', async () => {
    await remember('p1-one', { cwd: path.join(folderOf('p1-one'), 'src') });
    expect(store.read.commandRules('p1')).toMatchObject([{ folder: 'src' }]);
    expect(await asks('p1-two', { cwd: path.join(folderOf('p1-two'), 'src') })).toBe(false);
    expect(await asks('p1-two')).toBe(true);
  });

  it('asks again from the moment its rule is deleted', async () => {
    await remember('p1-one');
    const [rule] = store.read.commandRules('p1');
    approvals.handlers.deleteCommandRule!({ params: { id: rule!.id } } as never, visitor('remote', 'remote'));
    expect(await asks('p1-one')).toBe(true);
  });

  it('allows other open requests for the same command along with it, and no others', async () => {
    const same = [ask('p1-one'), ask('p1-two')];
    const others = [ask('p1-two', { command: 'npm run build' }), ask('p2-one')];
    const [first, second, ...rest] = openIds();
    decide(first!, { decision: 'allow', remember: true });
    expect(await Promise.all(same)).toEqual(['allow', 'allow']);
    expect(openIds()).toEqual(rest);
    expect(store.read.approval(second!)?.status).toBe('allowed');
    expect(store.read.events(0, 100).filter(({ type }) => type === 'approval.resolved')).toMatchObject([{ payload: { approvalId: first } }, { payload: { approvalId: second } }]);
    for (const id of rest) decide(id, { decision: 'deny' });
    expect(await Promise.all(others)).toEqual(['deny', 'deny']);
  });

  it('allows only the one request without "remember"', async () => {
    const both = [ask('p1-one'), ask('p1-two')];
    const [first, second] = openIds();
    decide(first!, { decision: 'allow' });
    expect(openIds()).toEqual([second]);
    decide(second!, { decision: 'deny' });
    expect(await Promise.all(both)).toEqual(['allow', 'deny']);
    expect(store.read.commandRules('p1')).toEqual([]);
  });
});

describe('what can be remembered', () => {
  it.each<[string, () => Partial<Command>]>([
    ['naming .git', () => ({ command: 'cat .git/config' })],
    ['with a known secret', () => ({ command: `curl -H "x: ghp_${'a'.repeat(30)}" example.com` })],
    ['in which the adapter has replaced a secret', () => ({ command: 'curl -H "Authorization: [removed]" example.com' })],
    ['of unknown shell', () => ({ shell: undefined })],
    ['of unknown place', () => ({ cwd: null })],
    ['in a relative place', () => ({ cwd: 'src' })],
    ['in a place that is gone', () => ({ cwd: path.join(folderOf('p1-one'), 'gone') })],
    ['above the working folder', () => ({ cwd: dir })],
    ['in another worktree', () => ({ cwd: folderOf('p1-two') })],
    ['too long to check', () => ({ command: 'x'.repeat(4001) })],
  ])('not a command %s, whatever the request says', async (_, more) => {
    const answer = ask('p1-one', { ...more(), canRemember: true } as Partial<Command>);
    const { id, detail } = lastOpen();
    expect(detail).toMatchObject({ kind: 'command', canRemember: false });
    expect(refusal(() => decide(id, { decision: 'allow', remember: true }))).toBe('rule_broken');
    expect(openIds()).toEqual([id]);
    decide(id, { decision: 'deny' });
    expect(await answer).toBe('deny');
    expect(store.read.commandRules('p1')).toEqual([]);
  });

  it('not a command behind a link that leads out of the working folder', async () => {
    const link = path.join(folderOf('p1-one'), 'out');
    symlinkSync(folderOf('p1-two'), link, 'junction');
    const answer = ask('p1-one', { cwd: link });
    expect(lastOpen().detail).toMatchObject({ canRemember: false });
    decide(lastOpen().id, { decision: 'deny' });
    await answer;
  });

  it('asks for .git even when a rule for it exists', async () => {
    const command = 'cat .git/config';
    store.tx(w => w.addCommandRule({ id: 'r', projectId: 'p1', shell: 'bash', folder: '', command, createdAt: 1 }));
    expect(await asks('p1-one', { command })).toBe(true);
  });

  it('nothing in a turn that may only read, and its rules do not count there', async () => {
    await remember('p1-one');
    const answer = ask('p1-one', {}, { access: 'read' });
    const { id, detail } = lastOpen();
    expect(detail).toMatchObject({ canRemember: false });
    expect(refusal(() => decide(id, { decision: 'allow', remember: true }))).toBe('rule_broken');
    decide(id, { decision: 'allow' });
    expect(await answer).toBe('allow');
  });
});

describe('a command in which the check found something', () => {
  const danger: Danger = { isCertain: true, why: 'outside', target: '/shop' };
  const unclear: Danger = { isCertain: false, why: 'unknown_target', target: '$X' };

  it.each([danger, unclear])('waits for the owner in every mode, also with a rule for it, and gets none: %j', async found => {
    await remember('p1-one');
    for (const access of ['write', 'full'] as const) {
      const answer = ask('p1-one', { danger: found }, { access });
      const { id, detail } = lastOpen();
      expect(detail).toMatchObject({ danger: found, canRemember: false });
      expect(refusal(() => decide(id, { decision: 'allow', remember: true }))).toBe('rule_broken');
      decide(id, { decision: 'allow' });
      expect(await answer).toBe('allow');
    }
    // Allowed once, and the next one asks again.
    expect(await asks('p1-one', { danger: found })).toBe(true);
    expect(store.read.commandRules('p1')).toHaveLength(1);
  });

  it('is not allowed along with another one that is remembered', async () => {
    const answers = [ask('p1-one'), ask('p1-two', { danger })];
    const [plain, flagged] = openIds();
    decide(plain!, { decision: 'allow', remember: true });
    expect(openIds()).toEqual([flagged]);
    decide(flagged!, { decision: 'deny' });
    expect(await Promise.all(answers)).toEqual(['allow', 'deny']);
  });

  it('shows no secret of it', async () => {
    const secret = `ghp_${'a'.repeat(30)}`;
    const answer = ask('p1-one', { command: `rm /shop/${secret}`, danger: { ...danger, target: `/shop/${secret}` } });
    decide(lastOpen().id, { decision: 'deny' });
    await answer;
    expect(JSON.stringify(store.read.events(0, 100))).not.toContain(secret);
  });

  it('ends the turn of an agent that tries it again and again', async () => {
    const reasons: string[] = [];
    const secret = `ghp_${'a'.repeat(30)}`;
    const tried = (command: string, found = danger) => ask('p1-one', { command, danger: found }, { stop: reason => reasons.push(reason) });
    const answered = async (decision: 'allow' | 'deny', ...given: Parameters<typeof tried>) => {
      const answer = tried(...given);
      decide(lastOpen().id, { decision });
      await answer;
    };
    // Neither what the owner allows counts, nor what only nobody can tell.
    for (let i = 0; i < 4; i += 1) await answered('allow', 'rm -rf /shop');
    for (let i = 0; i < 4; i += 1) await answered('deny', 'rm -rf $X', unclear);
    await answered('deny', 'rm -rf /shop');
    const open = tried('rm -rf /shop/a');
    expect(reasons).toEqual([]);
    expect(await tried(`rm -rf /shop/${secret}\n${'x'.repeat(500)}`)).toBe('deny');
    expect(reasons).toEqual([expect.stringMatching(/tried 3 dangerous commands in one turn\..*The last one: rm -rf \/shop\//)]);
    expect(reasons[0]).not.toContain(secret.slice(0, 12));
    expect(reasons[0]!.length).toBeLessThan(400);
    // Each turn counts for itself.
    const other = ask('p1-two', { danger }, { stop: reason => reasons.push(reason) });
    for (const id of openIds()) decide(id, { decision: 'deny' });
    expect(await Promise.all([open, other])).toEqual(['deny', 'deny']);
    expect(reasons).toHaveLength(1);
  });
});

describe('who can add a rule', () => {
  it.each([visitor('remote', 'remote'), visitor('local', 'remote'), visitor('remote', 'local')])('not a phone, whatever address it uses', async from => {
    const answer = ask('p1-one');
    const { id } = lastOpen();
    expect(refusal(() => decide(id, { decision: 'allow', remember: true }, from))).toBe('forbidden');
    expect(store.read.commandRules('p1')).toEqual([]);
    expect(openIds()).toEqual([id]);
    // It can still allow it once.
    decide(id, { decision: 'allow' }, from);
    expect(await answer).toBe('allow');
  });

  it('nobody once the request is over', async () => {
    const stop = new AbortController();
    const answer = ask('p1-one', {}, { signal: stop.signal });
    const { id } = lastOpen();
    stop.abort();
    expect(await answer).toBe('deny');
    expect(refusal(() => decide(id, { decision: 'allow', remember: true }))).toBe('expired');

    // One that an earlier run of the app has left open.
    store.tx(w => w.createApproval({ id: 'old', projectId: 'p1', turnId: 'p1-one', taskId: null, title: 'x', detail: { kind: 'command', command: 'npm test', cwd: null, shell: 'bash', canRemember: true }, createdAt: 1 }));
    expect(refusal(() => decide('old', { decision: 'allow', remember: true }))).toBe('expired');
    expect(store.read.approval('old')?.status).toBe('expired');
    await turnOfTheLoop();
    expect(store.read.commandRules('p1')).toEqual([]);
  });
});
