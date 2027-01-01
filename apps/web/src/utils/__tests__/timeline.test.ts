import type { PictureView, StoredEvent, TimelineItem } from '@orc/contracts';
import { approval, event, message, question, T0, textItem } from '../../testing/fixtures';
import { mergeNewestPage, prependPage, reduceTimeline, timelineKey, type TimelineData } from '../timeline';

const empty = (o: Partial<TimelineData> = {}): TimelineData => ({ sessionId: 's1', items: [], nextBefore: null, incomplete: false, ...o });
const run = (events: StoredEvent[], data = empty()) => events.reduce((state, next) => reduceTimeline(state, next), data);
const text = (seq: number, value: string, final = false) => event(seq, 'turn.text', { turnId: 'turn1', block: 'b', text: value, final });
const started = (seq: number, messageIds: string[] = []) =>
  event(seq, 'turn.started', { turnId: 'turn1', sessionId: 's1', taskId: null, accountId: 'a1', messageIds });
const tool = (seq: number, phase: 'start' | 'end', o: { ok?: boolean; summary?: string; picture?: PictureView } = {}) =>
  event(seq, 'turn.tool', { turnId: 'turn1', callId: 'c1', name: 'Read', summary: 'src/a.ts', phase, ...o });

describe('reduceTimeline', () => {
  it('should grow a text block and then replace it with the final one', () => {
    const streaming = run([text(1, 'Hel'), text(2, 'lo')]);
    expect(streaming.items).toMatchObject([{ kind: 'text', seq: 1, text: 'Hello', final: false }]);

    const done = run([text(3, 'Hello there', true)], streaming);
    expect(done.items).toMatchObject([{ seq: 1, text: 'Hello there', final: true }]);
  });

  it('should ignore a piece that comes after the final block', () => {
    expect(run([text(1, 'done', true), text(2, 'late')]).items).toMatchObject([{ text: 'done', final: true }]);
  });

  it('should show the message in place of the block it came from, under the same key', () => {
    const before = run([text(1, 'Answer', true)]);
    const answer = message({ id: 'm9', sender: 'lead', recipient: 'owner', body: 'Answer', badge: 'update', source: { turnId: 'turn1', block: 'b' } });

    const after = run([event(2, 'message.created', { message: answer }), text(3, 'again')], before);

    expect(after.items).toHaveLength(1);
    expect(after.items[0]).toMatchObject({ kind: 'message', seq: 2 });
    expect(timelineKey(after.items[0]!)).toBe(timelineKey(before.items[0]!));
  });

  it('should leave events of other sessions alone', () => {
    const data = empty({ items: [textItem(1)] });

    expect(run([event(2, 'turn.text', { turnId: 'x', block: 'b', text: 'no', final: false }, { sessionId: 's2' })], data)).toBe(data);
    expect(run([event(3, 'message.created', { message: message({ sessionId: 's2' }) })], data)).toBe(data);
  });

  it.each([
    [true, 'ok'],
    [false, 'failed'],
    [undefined, 'unknown'],
  ])('should end a tool call that reports ok=%s as %s', (ok, status) => {
    const { items } = run([tool(1, 'start'), tool(2, 'end', { ok, summary: '' })]);
    expect(items).toMatchObject([{ kind: 'tool', status, summary: 'src/a.ts' }]);
  });

  it('should keep the picture that a tool call read', () => {
    const picture: PictureView = { id: 'seen', type: 'image/png', bytes: 40 };
    expect(run([tool(1, 'start'), tool(2, 'end', { ok: true, summary: '', picture })]).items).toMatchObject([{ summary: 'src/a.ts', picture }]);
  });

  it('should close the turn and its open calls when the turn ends', () => {
    const { items } = run([started(1), tool(2, 'start'), event(3, 'turn.ended', { turnId: 'turn1', sessionId: 's1', outcome: 'limit', reason: 'Limit reached' })]);

    expect(items).toMatchObject([
      { kind: 'turn', state: 'limit', reason: 'Limit reached', endedAt: T0 + 3000 },
      { kind: 'tool', status: 'unknown' },
    ]);
  });

  it('should show when a message was read and when it went back to the inbox', () => {
    const queued = run([event(1, 'message.created', { message: message() })]);
    const read = run([event(2, 'message.delivered', { messageIds: ['m1'], turnId: 'turn1' }, { sessionId: 's1' })], queued);
    const back = run([event(3, 'message.delivered', { messageIds: ['m1'], turnId: null })], read);

    const turnOf = (data: TimelineData) => (data.items[0] as Extract<TimelineItem, { kind: 'message' }>).message.deliveredTurn;
    expect([turnOf(queued), turnOf(read), turnOf(back)]).toEqual([null, 'turn1', null]);
  });

  it('should add a message written before the session existed where it was written', () => {
    const early = message({ id: 'm0', sessionId: null, createdAt: T0 + 1500 });
    const data = empty({ items: [textItem(1), textItem(2)] });

    const next = reduceTimeline(data, started(3, ['m0']), [early]);

    expect(next.items.map(timelineKey)).toEqual(['text:turn1:b1', 'message:m0', 'text:turn1:b2', 'turn:turn1']);
    expect(next.incomplete).toBe(false);
  });

  it('should ask for the page again when a read message is unknown', () => {
    expect(run([started(1, ['gone'])]).incomplete).toBe(true);
  });

  it('should show a question that went on to the owner in its place', () => {
    const own = { sessionId: 's1' };
    const { items } = run([
      event(2, 'question.created', { question: question({ audience: 'lead' }) }, own),
      event(3, 'question.created', { question: question({ audience: 'owner' }) }, own),
    ]);
    expect(items).toMatchObject([{ seq: 2, question: { audience: 'owner' } }]);
  });

  it('should show a command once when it goes from the Manager to the owner, and what the Manager decided', () => {
    const own = { sessionId: 's1' };
    const asked = [event(1, 'approval.created', { approval: approval({ lead: { did: 'asked', reason: null } }) }, own)];
    expect(run([...asked, event(2, 'approval.created', { approval: approval({ lead: { did: 'passed_on', reason: 'Yours' } }) }, own)]).items).toMatchObject([{ seq: 1, approval: { lead: { did: 'passed_on' } } }]);
    expect(run([...asked, event(2, 'approval.resolved', { approvalId: 'ap1', status: 'denied', lead: { did: 'denied', reason: 'No' } })]).items).toMatchObject([{ approval: { status: 'denied', lead: { did: 'denied', reason: 'No' } } }]);
  });

  it('should say that a request was declined by itself', () => {
    const { items } = run([event(1, 'approval.created', { approval: approval({ ownerUntil: T0 }) }, { sessionId: 's1' }), event(2, 'approval.resolved', { approvalId: 'ap1', status: 'denied', unanswered: true })]);
    expect(items).toMatchObject([{ approval: { status: 'denied', unanswered: true } }]);
  });

  it('should follow approvals and questions', () => {
    const own = { sessionId: 's1' };
    const { items } = run([
      event(1, 'approval.created', { approval: approval() }, own),
      event(2, 'question.created', { question: question() }, own),
      event(3, 'approval.resolved', { approvalId: 'ap1', status: 'denied' }),
      event(4, 'question.answered', { question: question({ answer: 'SQLite', answeredAt: T0 }) }),
    ]);

    expect(items).toMatchObject([{ approval: { status: 'denied', decidedAt: T0 + 3000 } }, { question: { answer: 'SQLite' } }]);
  });
});

describe('timeline pages', () => {
  const page = (seqs: number[], nextBefore: number | null) => ({ items: seqs.map(seq => textItem(seq)), nextBefore, seq: 99 });
  const seqs = (data: TimelineData) => data.items.map(item => item.seq);

  it('should put an older page in front', () => {
    const next = prependPage(empty({ items: [textItem(3), textItem(4)], nextBefore: 3 }), page([1, 2], null));

    expect(seqs(next)).toEqual([1, 2, 3, 4]);
    expect(next.nextBefore).toBeNull();
  });

  it('should keep loaded older rows when the newest page is read again', () => {
    const next = mergeNewestPage('s1', empty({ items: [1, 2, 3].map(seq => textItem(seq, { text: 'old' })), nextBefore: 1, incomplete: true }), page([3, 4], 3));

    expect(seqs(next)).toEqual([1, 2, 3, 4]);
    expect(next.items[2]).toMatchObject({ text: 'text 3' });
    expect(next).toMatchObject({ nextBefore: 1, incomplete: false });
  });
});
