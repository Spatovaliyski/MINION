import type { TimelineItem } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { lentPage, lentWork, machine } from '../../testing/fixtures';
import { lentLook, lentStateText, lentTitle, withNews, worksForOthers } from '../lentWork';

const t = ((key: string, values?: object) => (values ? `${key} ${Object.values(values).join()}` : key)) as unknown as TFunction;
const text = (seq: number, said: string): TimelineItem => ({ kind: 'text', seq, at: 1, turnId: 'turn1', block: `b${seq}`, text: said, final: true });

describe('worksForOthers', () => {
  it('should be so while something is lent or still runs, and not for one that is unlinked', () => {
    const lending = { ...machine().lending, mode: 'checks' as const };
    expect(worksForOthers([])).toBe(false);
    expect(worksForOthers([machine({ running: { there: 2, here: 0 } })])).toBe(false);
    expect(worksForOthers([machine({ lending })])).toBe(true);
    expect(worksForOthers([machine({ running: { there: 0, here: 1 } })])).toBe(true);
    expect(worksForOthers([machine({ lending, state: 'unlinked' })])).toBe(false);
  });
});

describe('the words for lent work', () => {
  it('should say what it waits for, which check runs and how it ended', () => {
    expect(lentStateText(lentWork({ state: 'waiting' }), t)).toBe('lentWork.state.waiting MacBook');
    expect(lentStateText(lentWork({ state: 'checking', checks: [{ name: 'lint', status: 'passed' }, { name: 'test', status: 'running' }] }), t)).toBe('lentWork.state.checking_one test');
    expect(lentStateText(lentWork({ state: 'ended', end: 'limit' }), t)).toBe('lentWork.end.limit');
    expect(lentLook(lentWork({ state: 'waiting' }))).toEqual({ status: 'waiting', isMoving: false });
    expect(lentLook(lentWork({ state: 'ended', end: 'failed' }))).toEqual({ status: 'failed', isMoving: false });
  });

  it('should name what has no title', () => {
    expect([lentTitle(lentWork(), t), lentTitle(lentWork({ title: null }), t), lentTitle(lentWork({ title: null, kind: 'check' }), t)]).toEqual(['Build the login form', 'lentWork.a_task', 'lentWork.a_check']);
  });
});

describe('withNews', () => {
  it('should replace what changed, add what is new and drop what is no longer kept', () => {
    const { turn } = lentPage();
    const first = withNews([], { turn, steps: [text(2, 'a'), text(3, 'b')], firstSeq: 2 });
    expect(first.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    const next = withNews(first, { turn, steps: [text(4, 'd'), text(3, 'c')], firstSeq: 3 });
    expect(next.slice(1)).toEqual([text(3, 'c'), text(4, 'd')]);
  });
});
