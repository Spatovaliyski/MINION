import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEEP_LENT_WORK_MS, LENT_MAX_CHARS, LENT_MAX_ENDED, LENT_MAX_STEPS, type Id, type LentWorkPage, type LinkAgentEvent, type RemoteJobRecord } from '@orc/contracts';
import type { Core } from '../core.ts';
import { createLentWorks } from './lentWorks.ts';

afterEach(() => void vi.useRealTimers());

const MAIN = 'main';
const ref = (jobId: Id, machineId = MAIN) => ({ machineId, jobId });
const setup = () => {
  let now = 1000;
  const jobs = new Map<string, Partial<RemoteJobRecord>>();
  const logged: string[] = [];
  const read = {
    remoteJob: (machineId: Id, id: Id) => jobs.get(`${machineId}/${id}`) ?? null,
    projectCopies: () => [{ projectId: 'p1', name: 'Shop', roles: [{ name: 'developer', title: 'Full-Stack Developer' }] }],
    account: () => ({ alias: 'Work', provider: 'claude' }),
    machines: () => [{ id: MAIN, name: 'PC', pairedAt: 1 }, { id: 'other', name: 'PC', pairedAt: 2 }],
  };
  const works = createLentWorks({ store: { read }, clock: () => now, log: (_: string, text: string) => logged.push(text) } as unknown as Core);
  const begin = (jobId: Id, { machineId = MAIN, ...job }: Partial<RemoteJobRecord> = {}): void => {
    jobs.set(`${machineId}/${jobId}`, { projectId: 'p1', taskId: 't1', kind: 'change', epoch: 1, role: 'developer', accountId: 'a1', createdAt: now, ...job });
    works.accepted(ref(jobId, machineId), 'Build it');
  };
  const agent = (jobId = 'j1') => {
    begin(jobId);
    works.started(ref(jobId), `turn-${jobId}`);
    return (...events: LinkAgentEvent[]) => events.forEach(event => works.heard(ref(jobId), event));
  };
  const get = (jobId = 'j1', after = 0) => works.handlers.getLentWork!({ params: { id: MAIN, jobId }, query: { after } } as never, {} as never) as LentWorkPage;
  const list = () => works.handlers.listLentWork!({} as never, {} as never) as { running: LentWorkPage['work'][]; ended: LentWorkPage['work'][] };
  const ids = () => Object.values(list()).map(all => all.map(({ jobId }) => jobId));
  return { works, begin, agent, get, list, ids, logged, pass: (ms: number) => (now += ms) };
};
const text = (block: string, said: string): LinkAgentEvent => ({ type: 'text', block, text: said });
const tool = (callId: string, phase: 'start' | 'end'): LinkAgentEvent => ({ type: 'tool', callId, name: 'Read', summary: 'a.ts', phase, ...(phase === 'end' && { ok: true }) }) as LinkAgentEvent;
const done: LinkAgentEvent = { type: 'done', outcome: 'ok', text: 'Finished' };

describe('what runs here for others', () => {
  it('says for whom, what and how far, and only what is new since the last look', () => {
    const { works, begin, agent, get, list } = setup();
    begin('first');
    expect(list().running[0]).toMatchObject({ state: 'preparing', givenBy: 'PC', project: 'Shop', title: 'Build it', role: 'Full-Stack Developer', account: { alias: 'Work', provider: 'claude' } });
    const say = agent();
    say({ type: 'text_delta', block: 'b1', text: 'Loo' }, tool('c1', 'start'));
    const first = get();
    expect(first).toMatchObject({ work: { state: 'working' }, turn: { kind: 'turn', state: 'running' }, steps: [{ kind: 'text', text: 'Loo', final: false }, { kind: 'tool', status: 'running' }], isCut: false, todo: null });
    expect(get('j1', first.revision).steps).toEqual([]);

    say(text('b1', 'Looked'), { type: 'todo', steps: [{ text: 'Read', state: 'done' }] });
    const second = get('j1', first.revision);
    expect(second.steps).toMatchObject([{ seq: first.steps[0]!.seq, text: 'Looked', final: true }]);
    expect(second.todo?.steps).toHaveLength(1);

    works.asks(ref('j1'), 'ask', 'Run a command');
    expect(get().work).toMatchObject({ state: 'waiting', waitsFor: 'Run a command' });
    works.answered(ref('j1'), 'ask');
    say(done);
    expect(get()).toMatchObject({ work: { state: 'finishing', waitsFor: null }, turn: { state: 'ok' }, steps: [{}, { status: 'unknown' }] });
    works.ended(ref('j1'), null);
    expect(get().work).toMatchObject({ state: 'ended', end: 'done' });
  });

  it.each<[string, LinkAgentEvent | null, string]>([
    ['an error', { type: 'done', outcome: 'error', kind: 'process', text: 'It broke' }, 'failed'],
    ['a used up account', { type: 'done', outcome: 'limit', resetsAt: null, text: 'Used up' } as LinkAgentEvent, 'limit'],
    ['the main, before the agent is done', null, 'stopped'],
  ])('knows how it ended: %s', (_, event, end) => {
    const { works, agent, list } = setup();
    const say = agent();
    if (event) say(event);
    works.ended(ref('j1'), null);
    expect(list().ended[0]!.end).toBe(end);
  });

  it('follows checks by their names', () => {
    const { works, begin, list } = setup();
    begin('c1', { kind: 'check', taskId: null, role: null, accountId: null });
    works.checks(ref('c1'), ['lint', 'test']);
    expect(list().running[0]).toMatchObject({ state: 'preparing', role: null, account: null, checks: [{ name: 'lint', status: null }, { name: 'test', status: null }] });
    works.check(ref('c1'), 'lint', 'running');
    expect(list().running[0]!.state).toBe('checking');
    works.check(ref('c1'), 'lint', 'passed');
    works.check(ref('c1'), 'test', 'failed');
    expect(list().running[0]!.state).toBe('finishing');
    works.ended(ref('c1'), { failure: null });
    expect(list().ended[0]!.end).toBe('failed');
  });

  it('keeps a limited number of steps and letters, the newest ones, and says that the beginning is missing', () => {
    const { agent, get } = setup();
    const many = agent('many');
    for (let i = 0; i < LENT_MAX_STEPS + 5; i++) many(tool(`c${i}`, 'start'));
    const page = get('many');
    expect(page.steps).toHaveLength(LENT_MAX_STEPS);
    expect(page).toMatchObject({ isCut: true, firstSeq: page.steps[0]!.seq, turn: { seq: 1 } });

    const long = agent('long');
    long(text('a', 'a'.repeat(LENT_MAX_CHARS - 10)), text('b', 'b'.repeat(20)));
    expect(get('long')).toMatchObject({ isCut: true, steps: [{ text: 'b'.repeat(20) }] });
    for (let i = 0; i < 3; i++) long({ type: 'text_delta', block: 'c', text: `${i}`.repeat(LENT_MAX_CHARS / 2) });
    const [only, ...others] = get('long').steps as { text: string }[];
    expect(others).toEqual([]);
    expect(only!.text).toBe('1'.repeat(LENT_MAX_CHARS / 2) + '2'.repeat(LENT_MAX_CHARS / 2));
  });

  it('forgets what has ended after a while, and the oldest when there is too much', () => {
    const { works, begin, ids, get, pass } = setup();
    for (let i = 0; i < LENT_MAX_ENDED + 3; i++) {
      begin(`j${i}`);
      pass(1);
      works.ended(ref(`j${i}`), null);
    }
    begin('runs');
    expect(ids()).toEqual([['runs'], Array.from({ length: LENT_MAX_ENDED }, (_, i) => `j${LENT_MAX_ENDED + 2 - i}`)]);
    pass(KEEP_LENT_WORK_MS);
    expect(() => get('j10')).toThrow('Nothing of this work');
    expect(ids()).toEqual([['runs'], []]);
  });

  it('forgets a main, a project, or the runs of a task so far, and hears nothing more of them', () => {
    const { works, begin, ids } = setup();
    const fill = (): void => {
      begin('a1');
      begin('a2', { epoch: 2 });
      begin('b', { taskId: 't2' });
      begin('c', { projectId: 'p2' });
      begin('d', { machineId: 'other' });
    };
    fill();
    works.forget({ machineId: MAIN, projectId: 'p1', taskId: 't1', epoch: 1 });
    works.ended(ref('a1'), null);
    expect(ids()).toEqual([['a2', 'b', 'c', 'd'], []]);
    works.forget({ machineId: MAIN, projectId: 'p1' });
    expect(ids()[0]).toEqual(['c', 'd']);
    works.forget({ machineId: MAIN });
    expect(ids()[0]).toEqual(['d']);
    works.stop();
    expect(ids()).toEqual([[], []]);
  });

  it('never throws at the one who tells it something', () => {
    const { works, agent, logged } = setup();
    agent()({ type: 'tool', callId: 'c', name: null, summary: null, phase: 'start' } as never);
    expect(logged).toHaveLength(1);
    works.heard(ref('unknown'), done);
  });
});
