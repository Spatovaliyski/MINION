import type { TimelineItem } from '@orc/contracts';
import { approval, message, T0, textItem } from '../../testing/fixtures';
import { currentStep, toRows } from '../transcript';

const tool = (seq: number, o: Partial<Extract<TimelineItem, { kind: 'tool' }>> = {}): TimelineItem => ({
  kind: 'tool', seq, at: T0, turnId: 'turn1', callId: `c${seq}`, name: 'Read', summary: `file ${seq}`, status: 'ok', ...o,
});
const turn = (seq: number, state: 'running' | 'ok' | 'error'): TimelineItem => ({
  kind: 'turn', seq, at: T0, turnId: `turn${seq}`, state, errorKind: null, reason: null, endedAt: null,
});
const said = (seq: number, o: Parameters<typeof message>[0]): TimelineItem => ({ kind: 'message', seq, at: T0, message: message({ id: `m${seq}`, ...o }) });

const asked = (o: Parameters<typeof approval>[0]): TimelineItem => ({ kind: 'approval', seq: 1, at: T0, approval: approval(o) });

describe('toRows', () => {
  it('should fold tool calls that follow each other', () => {
    const rows = toRows([tool(1), tool(2), textItem(3), tool(4)], 's1', null);

    expect(rows.map(row => (row.kind === 'steps' ? row.steps.length : row.kind))).toEqual([2, 'agent', 1]);
    expect(rows[0]!.key).toBe('tool:turn1:c1');
  });

  it('should leave out turns that run or ended well, and blank text', () => {
    const rows = toRows([turn(1, 'running'), turn(2, 'ok'), turn(3, 'error'), textItem(4, { text: ' \n' })], 's1', null);
    expect(rows.map(row => row.kind)).toEqual(['ended']);
  });

  it('should tell streaming text from text that was cut off', () => {
    const items = [textItem(1, { final: false }), textItem(2, { final: false, turnId: 'turn2' })];
    expect(toRows(items, 's1', 'turn2')).toMatchObject([{ state: 'cut' }, { state: 'streaming' }]);
  });

  it('should leave out the id that the Manager answers a question with', () => {
    const body = 'Which tone?\n\nQuestion id: e4771c76-2145-46fe-b5c0-1dd705fb02b3';

    expect(toRows([said(1, { sender: 'task:t1', sessionId: 's2', taskId: 't1', body })], 's1', null)).toMatchObject([{ kind: 'agent', text: 'Which tone?' }]);
  });

  it('should tell apart the owner, this agent, another agent and the app', () => {
    const rows = toRows(
      [
        said(1, {}),
        said(2, { sender: 'lead', recipient: 'owner', badge: 'update' }),
        said(3, { sender: 'task:t1', sessionId: 's2', taskId: 't1', badge: 'needs_review' }),
        said(4, { sender: 'system', badge: 'failed' }),
      ],
      's1',
      null,
    );
    expect(rows).toMatchObject([
      { kind: 'owner' },
      { kind: 'agent', from: null, badge: 'update' },
      { kind: 'agent', from: 'task:t1', fromSessionId: 's2', badge: 'needs_review' },
      { kind: 'notice', badge: 'failed' },
    ]);
  });
});

describe('the end of a turn', () => {
  const ended: TimelineItem = { kind: 'turn', seq: 1, at: T0, turnId: 'turn1', state: 'interrupted', errorKind: null, reason: 'Stopped', endedAt: T0 };
  const kinds = (...items: TimelineItem[]) => toRows([ended, ...items], 's1', null).map(row => row.kind);

  it('should come after everything the turn did, and before what came later', () => {
    const answer = said(3, { sender: 'lead', recipient: 'owner', source: { turnId: 'turn1', block: 'a' } });
    expect(kinds(tool(2), answer, said(4, {}))).toEqual(['steps', 'agent', 'ended', 'owner']);
    expect(kinds(asked({}), textItem(5, { turnId: 'turn2' }))).toEqual(['approval', 'ended', 'agent']);
  });

  it('should show after text that was never shown, and when the turn did nothing', () => {
    expect(kinds(textItem(2, { turnId: 'turn1', text: ' ' }))).toEqual(['ended']);
    expect(kinds(said(2, {}))).toEqual(['ended', 'owner']);
  });
});

describe('currentStep', () => {
  it.each([
    [[], { kind: 'thinking' }],
    [[tool(1, { status: 'running' })], { kind: 'tool', name: 'Read', summary: 'file 1' }],
    [[tool(1, { status: 'running', summary: '' })], { kind: 'tool', name: 'Read', summary: '' }],
    [[tool(1)], { kind: 'thinking' }],
    [[tool(1, { status: 'running' }), textItem(2, { final: false })], { kind: 'writing' }],
    [[tool(1, { status: 'running', turnId: 'other' })], { kind: 'thinking' }],
    [[asked({}), tool(2, { status: 'running' })], { kind: 'approval' }],
    [[asked({ lead: { did: 'asked', reason: null } })], { kind: 'manager' }],
    [[asked({ lead: { did: 'passed_on', reason: null } })], { kind: 'approval' }],
    [[asked({ status: 'allowed' })], { kind: 'thinking' }],
    [[asked({ turnId: 'other' })], { kind: 'thinking' }],
  ] as [TimelineItem[], unknown][])('should read the step from what was reported last (%#)', (items, expected) => {
    expect(currentStep(items, 'turn1')).toEqual(expected);
  });
});
