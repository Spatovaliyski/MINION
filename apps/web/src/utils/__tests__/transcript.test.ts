import { SHOWN_PICTURE, type TimelineItem } from '@orc/contracts';
import { approval, message, question, T0, textItem } from '../../testing/fixtures';
import { continuedKeys, currentStep, foldTurns, toRows } from '../transcript';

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

  it('should show a picture that an agent put into its message, also once the turn is over', () => {
    const picture = { id: 'p1', type: 'image/png' as const, bytes: 40 };
    const items = [turn(1, 'ok'), tool(2), textItem(3), tool(4, { name: SHOWN_PICTURE, summary: 'The page', picture }), tool(5, { name: SHOWN_PICTURE })];
    const rows = toRows(items, 's1', null);
    expect(rows.map(row => row.kind)).toEqual(['steps', 'agent', 'picture']);
    expect(rows[2]).toMatchObject({ what: 'The page', picture });
    expect(foldTurns(rows, items, null, new Set()).map(row => row.kind)).toEqual(['worked', 'agent', 'picture']);
  });

  it('should leave out turns that run or ended well, and blank text', () => {
    const rows = toRows([turn(1, 'running'), turn(2, 'ok'), turn(3, 'error'), textItem(4, { text: ' \n' })], 's1', null);
    expect(rows.map(row => row.kind)).toEqual(['ended']);
  });

  it('should tell streaming text from text that was cut off', () => {
    const items = [textItem(1, { final: false }), textItem(2, { final: false, turnId: 'turn2' })];
    expect(toRows(items, 's1', 'turn2')).toMatchObject([{ state: 'cut' }, { state: 'streaming' }]);
  });

  it('should put a question of a worker and its answer into one row, without the id, and leave its own chat to the question itself', () => {
    const body = 'Which tone?\n\nQuestion id: q1';
    const asked = said(1, { sender: 'task:t1', sessionId: 's2', taskId: 't1', body });
    const answered = { ...asked, question: question({ answer: 'Calm' }) } as TimelineItem;

    expect(toRows([asked], 's1', null)).toMatchObject([{ kind: 'talk', from: 'task:t1', to: 'lead', text: 'Which tone?', question: null }]);
    expect(toRows([answered], 's1', null)).toMatchObject([{ kind: 'talk', question: { answer: 'Calm' } }]);
    expect(toRows([asked], 's2', null)).toEqual([]);
  });

  it('should tell in the chat of the Manager what it told a worker, and show that worker the whole text', () => {
    const told = said(1, { sender: 'lead', recipient: 'task:t1', taskId: 't1', body: 'Use blue' });
    expect(toRows([told], 's1', null)).toMatchObject([{ kind: 'talk', from: 'lead', to: 'task:t1', text: 'Use blue' }]);
    expect(toRows([told], 's2', null)).toMatchObject([{ kind: 'agent', from: 'lead', text: 'Use blue' }]);
  });

  it('should leave out the step that the live row shows, and only that one', () => {
    const items = [tool(1), tool(2, { status: 'running' })];
    expect(toRows(items, 's1', 'turn1', 'c2')).toMatchObject([{ kind: 'steps', steps: [{ callId: 'c1' }] }]);
    expect(toRows(items, 's1', null, 'c2')).toMatchObject([{ kind: 'steps', steps: [{ callId: 'c1' }, { callId: 'c2' }] }]);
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

describe('foldTurns', () => {
  const begun = (state: 'running' | 'ok' | 'error', endedAt: number | null = T0 + 90_000): TimelineItem => ({ kind: 'turn', seq: 1, at: T0, turnId: 'turn1', state, errorKind: null, reason: state === 'error' ? 'Broke' : null, endedAt });
  const fold = (items: TimelineItem[], { running = null as string | null, open = [] as string[] } = {}) => foldTurns(toRows(items, 's1', running), items, running, new Set(open));
  const say = (seq: number, text: string) => textItem(seq, { turnId: 'turn1', text });
  const work = [tool(2), say(3, 'Now the tests'), tool(4), tool(5, { status: 'failed' }), say(6, 'Done')];

  it('should put the work of a turn that is over behind one line, but for its last words and what failed', () => {
    expect(fold([begun('ok'), ...work])).toMatchObject([
      { kind: 'worked', key: 'worked:turn1', ms: 90_000, steps: 3, failed: 1, inSight: [{ callId: 'c5' }] },
      { kind: 'agent', text: 'Done' },
    ]);
  });

  it('should show all of it below that line once it is opened', () => {
    const rows = fold([begun('ok'), ...work], { open: ['worked:turn1'] });
    expect(rows.map(row => (row.kind === 'agent' ? row.text : row.kind))).toEqual(['worked', 'steps', 'Now the tests', 'steps', 'Done']);
  });

  it('should fold nothing of a turn that runs, or of which the end of a step is missing', () => {
    expect(fold([begun('running', null), ...work], { running: 'turn1' }).some(row => row.kind === 'worked')).toBe(false);
    expect(fold([tool(1, { status: 'running' })]).map(row => row.kind)).toEqual(['steps']);
  });

  it('should keep why a turn failed, what was declined and what waits for an answer in sight', () => {
    const rows = fold([begun('error'), tool(2), asked({ status: 'denied' }), { ...asked({ id: 'ap2', status: 'allowed' }), seq: 9 } as TimelineItem]);
    expect(rows.map(row => (row.kind === 'approval' ? row.approval.status : row.kind))).toEqual(['worked', 'denied', 'ended']);
  });

  it('should tell no time while the beginning of the turn is not loaded, and leave words without work alone', () => {
    expect(fold([tool(2), say(3, 'Done')])).toMatchObject([{ kind: 'worked', ms: null }, { kind: 'agent' }]);
    expect(fold([say(2, 'One'), say(3, 'Two')]).map(row => row.kind)).toEqual(['agent', 'agent']);
  });
});

describe('continuedKeys', () => {
  const continued = (...items: TimelineItem[]) => continuedKeys(toRows(items, 's1', 'turn1')).size;

  it('should find what an agent goes on to say in the same turn, until somebody else speaks', () => {
    const [first, second] = [textItem(1, { turnId: 'turn1' }), textItem(3, { turnId: 'turn1' })];
    expect(continued(first, tool(2), second)).toBe(1);
    expect(continued(first, said(2, {}), second)).toBe(0);
    expect(continued(first, textItem(3, { turnId: 'turn2' }))).toBe(0);
  });
});

describe('currentStep', () => {
  const activity = (at: number, what: object): TimelineItem => ({ kind: 'turn', seq: 1, at: T0, turnId: 'turn1', state: 'running', errorKind: null, reason: null, endedAt: null, activity: { at, what } }) as TimelineItem;

  it.each([
    [[], { kind: 'thinking' }],
    [[tool(1, { status: 'running' })], { kind: 'tool', step: { summary: 'file 1' }, since: T0 }],
    [[tool(1, { status: 'running', summary: '' })], { kind: 'tool', step: { summary: '' } }],
    [[tool(1)], { kind: 'thinking' }],
    [[tool(1, { status: 'running' }), textItem(2, { final: false })], { kind: 'writing' }],
    [[activity(T0 + 9000, { kind: 'writing', file: 'a.ts' }), tool(1)], { kind: 'file', file: 'a.ts', since: T0 + 9000 }],
    [[activity(T0 + 9000, { kind: 'retrying', why: 'server', until: null }), textItem(2, { final: false })], { kind: 'retrying', why: 'server' }],
    // It has done something since.
    [[activity(T0, { kind: 'compacting' }), tool(1, { endedAt: T0 + 5000 })], { kind: 'thinking', since: T0 + 5000 }],
    [[activity(T0, { kind: 'thinking' }), tool(1, { status: 'running' })], { kind: 'tool' }],
    [[tool(1, { status: 'running', turnId: 'other' })], { kind: 'thinking' }],
    [[asked({}), tool(2, { status: 'running' })], { kind: 'approval' }],
    [[asked({ lead: { did: 'asked', reason: null } })], { kind: 'manager' }],
    [[asked({ lead: { did: 'passed_on', reason: null } })], { kind: 'approval' }],
    [[asked({ status: 'allowed' })], { kind: 'thinking' }],
    [[asked({ turnId: 'other' })], { kind: 'thinking' }],
  ] as [TimelineItem[], unknown][])('should read the step from what was reported last (%#)', (items, expected) => {
    expect(currentStep(items, 'turn1')).toMatchObject(expected as object);
  });
});
