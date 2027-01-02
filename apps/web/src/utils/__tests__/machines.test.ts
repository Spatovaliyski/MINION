import { HELPER_GRACE_MS } from '@orc/contracts';
import { handover, machine, offer, project, T0, task } from '../../testing/fixtures';
import { allSlots, decidesHere, helpersIn, placeOfTask, reviewLine, silenceOf, slotsOf } from '../machines';
import { isMoving, mainNeeds } from '../mainNeed';

const run = (o: object = {}) => ({ id: 'g1', taskId: 't1', phase: 'verify', gate: 'test', sha: 'a', configHash: 'h', status: 'running', exitCode: null, startedAt: 1, endedAt: null, ...o }) as never;
const away = machine({ state: 'offline', lastSeenAt: T0 });

describe('helpersIn', () => {
  it('should have those that lend something or are still at it, and no unlinked one', () => {
    const list = [machine(), machine({ id: 'a', offer: offer() }), machine({ id: 'b', running: { there: 1, here: 0 } }), machine({ id: 'c', offer: offer(), state: 'unlinked' })];
    expect(helpersIn(list).map(({ id }) => id)).toEqual(['a', 'b']);
  });
});

describe('slotsOf', () => {
  it.each([
    ['nothing at work', { slots: 2, free: 2 }, 0, { used: 0, free: 2, total: 2 }],
    ['one job', { slots: 2, free: 1 }, 1, { used: 1, free: 1, total: 2 }],
    ['one of another computer', { slots: 2, free: 1 }, 0, { used: 1, free: 1, total: 2 }],
    ['one it has not told of yet', { slots: 2, free: 2 }, 1, { used: 1, free: 1, total: 2 }],
    ['more than it has since its owner chose fewer', { slots: 1, free: 0 }, 2, { used: 2, free: 0, total: 1 }],
  ])('should count %s', (_, offered, there, expected) => {
    expect(slotsOf(machine({ offer: offer(offered), running: { there, here: 0 } }))).toEqual(expected);
  });
});

describe('allSlots', () => {
  it('should add up only what can be used now', () => {
    expect(allSlots([machine({ offer: offer() }), machine({ offer: offer({ slots: 3, free: 0 }) }), machine({ offer: offer(), state: 'offline' })])).toEqual({ used: 4, total: 5 });
    expect(allSlots([away])).toBeNull();
  });
});

describe('decidesHere', () => {
  it.each([
    [undefined, true],
    ['here', true],
    ['moving', true],
    ['elsewhere', false],
    ['arrived', false],
    ['conflict', false],
  ] as const)('should say for %s whether the project can be changed here', (state, expected) => {
    expect(decidesHere(project(state && { main: { state, machineId: null, epoch: 1 } }))).toBe(expected);
  });
});

describe('placeOfTask', () => {
  it('should go by a check that runs, and have nothing for a task that is over', () => {
    const row = task({ state: 'verifying', machineId: 'm1' });
    expect(placeOfTask(row)).toBe('m1');
    expect(placeOfTask(row, [run({ machineId: 'm2' })])).toBe('m2');
    expect(placeOfTask(row, [run()])).toBeUndefined();
    expect(placeOfTask({ ...row, state: 'merged' })).toBeUndefined();
  });
});

describe('silenceOf', () => {
  const row = task({ state: 'running', machineId: 'm1', headSha: null });

  it('should say nothing of a computer that answers, or is unknown', () => {
    expect(silenceOf(row, [machine()], T0)).toBeNull();
    expect(silenceOf(row, [], T0)).toBeNull();
  });

  it('should name the time only as long as it is to come', () => {
    expect(silenceOf(row, [away], T0)).toMatchObject({ key: 'linked.task.silent_until' });
    expect(silenceOf(row, [away], T0 + HELPER_GRACE_MS)).toMatchObject({ key: 'linked.task.silent' });
    expect(silenceOf({ ...row, headSha: 'a'.repeat(40) }, [away], T0)).toMatchObject({ key: 'linked.task.silent_kept_until' });
  });

  it('should say that a task chosen for it waits for it', () => {
    expect(silenceOf({ ...row, runsOn: 'm1' }, [away], T0)).toMatchObject({ key: 'linked.task.silent_chosen_until' });
    expect(silenceOf({ ...row, runsOn: 'm1', headSha: 'a'.repeat(40) }, [away], T0)).toMatchObject({ key: 'linked.task.silent_kept_until' });
  });
});

describe('reviewLine', () => {
  it('should name who checked this commit, and no check of an older one', () => {
    const runs = [run({ status: 'passed', machineId: 'm2' }), run({ status: 'passed', machineId: 'm3', sha: 'old' })];
    expect(reviewLine(['m1'], runs, 'a', true, id => id)).toEqual(['linked.task.review_checked', { names: 'm1', checked: 'm2' }]);
    expect(reviewLine(['m1'], [], 'a', true, id => id)).toEqual(['linked.task.review', { names: 'm1' }]);
    // Without checks nothing is said about any.
    expect(reviewLine(['m1'], [], 'a', false, id => id)).toEqual(['linked.task.review_no_checks', { names: 'm1' }]);
  });
});

describe('mainNeeds', () => {
  it('should have what this computer decides, and nothing that only goes on', () => {
    const moves = [
      handover(),
      handover({ id: 'h2', direction: 'in' }),
      handover({ id: 'h3', direction: 'in', state: 'copying' }),
      handover({ id: 'h4', direction: 'in', state: 'done', needsConfirmation: true }),
    ];
    const both = project({ main: { state: 'conflict', machineId: 'm1', epoch: 2 } });
    expect(mainNeeds([project(), both], moves).map(({ key }) => key)).toEqual(['proposal:h2', 'arrived:h4', 'conflict:p1']);
    expect(moves.filter(isMoving).map(({ id }) => id)).toEqual(['h3']);
  });
});
