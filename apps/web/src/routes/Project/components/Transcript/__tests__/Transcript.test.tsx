import { SHOWN_PICTURE, type TimelineItem } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';
import { account, approval, event, groupUsage, message, overview, question, role, session, snapshot, T0, task, textItem } from '../../../../../testing/fixtures';
import { installLayout, resizeView } from '../../../../../testing/layout';

const TIMELINE = 'GET /api/sessions/s1/timeline';
const running = { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [session({ runningTurn: { id: 'turn9', startedAt: Date.now() - 65_000 } })] }) };
const texts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => textItem(from + index));
const page = (items: TimelineItem[], nextBefore: number | null = null) => ({ items, nextBefore, seq: 1000 });

const setup = async (items: TimelineItem[], answers: Answers = {}) => {
  const app = await openApp('/projects/p1', { [TIMELINE]: page(items), ...answers });
  // The snapshot of the timeline is newer than the overview, so events continue from there.
  const list = () => screen.getByRole('region', { name: 'session.messages' });
  const distanceFromEnd = () => list().scrollHeight - list().clientHeight - list().scrollTop;
  const scrollTo = async (top: number) => {
    act(() => list().scrollTo({ top }));
    await settle(200);
  };
  return { ...app, list, distanceFromEnd, scrollTo };
};
const events = (count: number) => Array.from({ length: count }, (_, index) => event(11 + index, 'task.progress', { taskId: 'none', text: '' }));
/** Moves the stream past the page, so that the next event applies to it. */
const catchUp = (daemon: Awaited<ReturnType<typeof openApp>>['daemon']) => act(() => daemon.sendEvents(...events(990)));

beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Transcript', () => {
  it('should open at the end and draw only what is in view', async () => {
    const { distanceFromEnd } = await setup(texts(1, 300));

    expect(distanceFromEnd()).toBeLessThanOrEqual(1);
    expect(screen.getByText('text 300')).toBeTruthy();
    expect(screen.queryByText('text 1')).toBeNull();
    expect(screen.getAllByRole('article').length).toBeLessThan(40);
  });

  it('should say that a question of the Manager went to another role', async () => {
    await setup([
      { kind: 'question', seq: 1, at: T0, question: question({ audience: 'lead', askedRole: 'designer', taskIds: [], options: [] }) },
      { kind: 'question', seq: 2, at: T0, question: question({ id: 'q2', body: 'Which colour?', taskIds: [], options: [] }) },
    ]);
    expect(screen.getByText('Which colour?')).toBeTruthy();
    expect(screen.getAllByText('needs.asked_role')).toHaveLength(1);
  });

  it('should not flash the way back to the end while it follows', async () => {
    const { daemon } = await setup(texts(1, 50));
    catchUp(daemon);
    await settle();
    const shown: string[] = [];
    const observer = new MutationObserver(records =>
      records.forEach(({ addedNodes }) => addedNodes.forEach(node => shown.push(...(/session\.(jump_to_latest|new_messages)/.exec(node.textContent ?? '') ?? [])))),
    );
    observer.observe(document.body, { childList: true, subtree: true });

    for (let seq = 1001; seq <= 1005; seq++) {
      act(() => daemon.sendEvents(event(seq, 'turn.text', { turnId: 'turn9', block: `n${seq}`, text: 'new', final: true })));
      await settle();
    }
    observer.disconnect();

    expect(screen.getAllByText('new')).toHaveLength(5);
    expect(shown).toEqual([]);
  });

  it('should follow new messages while at the end', async () => {
    const { daemon, distanceFromEnd } = await setup(texts(1, 50));
    catchUp(daemon);

    act(() => daemon.sendEvents(event(1001, 'turn.text', { turnId: 'turn9', block: 'x', text: 'Newest', final: true })));
    await settle();

    expect(screen.getByText('Newest')).toBeTruthy();
    expect(distanceFromEnd()).toBeLessThanOrEqual(1);
    expect(screen.queryByRole('button', { name: 'session.new_messages' })).toBeNull();
  });

  // A message that waits stays the last row, so only what is above it changes. The line of a merge stands where it was asked for.
  describe('with a row that waits below', () => {
    const merge = approval({ turnId: null, taskId: 't1', title: 'Merge it', detail: { kind: 'merge', headSha: 'a'.repeat(40), recommendation: null } });
    const withMerge = {
      'GET /api/projects/p1/snapshot': snapshot({ sessions: [session()], tasks: [task({ state: 'merging' })], approvals: [merge] }),
      'GET /api/tasks/t1/diff': { baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40), files: [], patch: '', nextCursor: null, flags: [] },
    };
    const withQueued = { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [session()], queuedMessages: [message({ sessionId: null, body: 'And then this' })] }) };
    const newest = event(1001, 'turn.text', { turnId: 'turn9', block: 'x', text: 'Newest', final: true });

    it.each([
      ['a merge', withMerge],
      ['a queued message', withQueued],
    ])('should follow new messages above %s', async (_what, answers) => {
      const { daemon, distanceFromEnd } = await setup(texts(1, 50), answers);
      catchUp(daemon);
      await settle(200);

      act(() => daemon.sendEvents(newest));
      await settle(200);

      expect(screen.getByText('Newest')).toBeTruthy();
      expect(distanceFromEnd()).toBeLessThanOrEqual(1);
      expect(screen.queryByRole('button', { name: /session\.(new_messages|jump_to_latest)/ })).toBeNull();
    });

    it('should tell someone who scrolled up that something is new, without moving them', async () => {
      const { daemon, list, scrollTo } = await setup(texts(1, 50), withMerge);
      catchUp(daemon);
      await scrollTo(2000);
      expect(screen.getByRole('button', { name: 'session.jump_to_latest' })).toBeTruthy();

      act(() => daemon.sendEvents(newest));
      await settle(200);

      expect(screen.getByRole('button', { name: 'session.new_messages' })).toBeTruthy();
      expect(list().scrollTop).toBe(2000);
    });
  });

  it('should stay put while scrolled up and lead back to what is new', async () => {
    const { daemon, list, scrollTo, distanceFromEnd } = await setup(texts(1, 50));
    catchUp(daemon);
    await scrollTo(2000);
    expect(screen.getByRole('button', { name: 'session.jump_to_latest' })).toBeTruthy();

    act(() => daemon.sendEvents(event(1001, 'turn.text', { turnId: 'turn9', block: 'x', text: 'Newest', final: true })));
    await settle();
    expect(list().scrollTop).toBe(2000);

    fireEvent.click(screen.getByRole('button', { name: 'session.new_messages' }));
    await settle(200);
    expect(distanceFromEnd()).toBeLessThanOrEqual(1);
    expect(screen.getByText('Newest')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /session\.(new_messages|jump_to_latest)/ })).toBeNull();
  });

  it.each([
    ['be back at the end', 2000, 0],
    ['stay where the user was reading', 0, 2000],
  ])('should, after the tab was hidden, %s', async (_what, lostAt, readAt) => {
    const { distanceFromEnd, list, scrollTo } = await setup(texts(1, 50));
    if (readAt > 0) await scrollTo(readAt);
    const show = (state: DocumentVisibilityState) => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };

    show('hidden');
    // Without frames the virtualizer can't follow, and gives up after a few seconds.
    if (lostAt > 0) await scrollTo(lostAt);
    show('visible');
    await settle(200);

    if (readAt > 0) expect(list().scrollTop).toBe(readAt);
    else expect(distanceFromEnd()).toBeLessThanOrEqual(1);
  });

  it('should stay at the end when the view gets smaller, and in place when scrolled up', async () => {
    const { distanceFromEnd, list, scrollTo } = await setup(texts(1, 50));

    act(() => resizeView(250));
    await settle(200);
    expect(distanceFromEnd()).toBeLessThanOrEqual(1);
    expect(screen.queryByRole('button', { name: /session\.(new_messages|jump_to_latest)/ })).toBeNull();

    await scrollTo(2000);
    act(() => resizeView(150));
    await settle(200);
    expect(list().scrollTop).toBe(2000);
  });

  it('should load older messages near the start and keep the reading position', async () => {
    let arrive!: (value: unknown) => void;
    const { daemon, list, scrollTo } = await setup([], {
      [TIMELINE]: ({ url }: { url: URL }) => (url.searchParams.has('before') ? new Promise(done => (arrive = done)) : page(texts(51, 100), 51)),
    });
    const older = () => daemon.calls.filter(({ call }) => call === TIMELINE).length - 1;
    expect(older()).toBe(0);
    const rowTop = (text: string) => parseFloat(screen.getByText(text).closest<HTMLElement>('[data-index]')!.style.top) - list().scrollTop;

    await scrollTo(300);
    expect(screen.getByText('session.loading_older')).toBeTruthy();
    const before = rowTop('text 55');
    arrive(page(texts(1, 50)));
    await settle(200);

    expect(older()).toBe(1);
    expect(rowTop('text 55')).toBeCloseTo(before, 0);
    await scrollTo(0);
    expect(screen.getByText('text 1')).toBeTruthy();
    expect(older()).toBe(1);
  });

  it('should not ask again by itself when older messages fail to load', async () => {
    const { daemon, scrollTo } = await setup([], { [TIMELINE]: ({ url }: { url: URL }) => (url.searchParams.has('before') ? failWith('internal')() : page(texts(51, 100), 51)) });

    await scrollTo(0);
    await scrollTo(50);

    expect(screen.getByText('session.older_failed')).toBeTruthy();
    expect(daemon.calls.filter(({ call }) => call === TIMELINE)).toHaveLength(2);
  });

  it('should keep the element of a streaming text until it became a message', async () => {
    const { daemon } = await setup([], running);
    catchUp(daemon);
    const piece = (seq: number, text: string, final = false) => event(seq, 'turn.text', { turnId: 'turn9', block: 'a', text, final });

    act(() => daemon.sendEvents(piece(1001, 'Hel')));
    await settle();
    const element = screen.getByRole('article');
    expect(screen.getByText('session.live.writing')).toBeTruthy();

    const answer = message({ id: 'm9', sender: 'lead', recipient: 'owner', body: 'Hello there', badge: 'needs_review', source: { turnId: 'turn9', block: 'a' } });
    act(() => daemon.sendEvents(piece(1002, 'lo'), piece(1003, 'Hello there', true), event(1004, 'message.created', { message: answer })));
    await settle();

    expect(screen.getAllByRole('article')).toEqual([element]);
    expect(element.textContent).toContain('Hello there');
    expect(screen.getByText('session.badge.needs_review')).toBeTruthy();
    expect(screen.getByText('session.live.thinking')).toBeTruthy();
    expect(screen.getByText('session.live.whole_turn')).toBeTruthy();
  });

  it('should fold many tool calls and open them on request', async () => {
    const tools = Array.from({ length: 12 }, (_, index): TimelineItem => ({
      kind: 'tool', seq: index + 1, at: T0, turnId: 'turn9', callId: `c${index}`, name: 'Read', summary: `file ${index}`, status: 'ok',
    }));
    await setup(tools, running);
    expect(screen.queryByText('session.does.read · file 0')).toBeNull();
    expect(screen.getByText('session.does.read · file 11')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'session.steps' }));

    expect(screen.getByText('session.does.read · file 0')).toBeTruthy();
  });

  it('should fold the work of a turn when it ends, and open it on request', async () => {
    const begun: TimelineItem = { kind: 'turn', seq: 1, at: T0, turnId: 'turn9', state: 'running', errorKind: null, reason: null, endedAt: null };
    const step: TimelineItem = { kind: 'tool', seq: 2, at: T0, turnId: 'turn9', callId: 'c1', name: 'Bash', summary: 'pnpm test', status: 'running' };
    const { daemon } = await setup([begun, step], running);
    catchUp(daemon);
    // Once, at the end of the turn.
    expect(screen.getAllByText('session.does.run · pnpm test')).toHaveLength(1);

    act(() => daemon.sendEvents(event(1001, 'turn.tool', { turnId: 'turn9', callId: 'c1', name: 'Bash', summary: '', phase: 'end', ok: true })));
    await settle();
    expect(screen.getByText('session.live.thinking')).toBeTruthy();
    expect(screen.getByText('session.does.run · pnpm test')).toBeTruthy();

    act(() => daemon.sendEvents(event(1002, 'turn.ended', { turnId: 'turn9', sessionId: 's1', outcome: 'ok' })));
    await settle();
    expect(screen.queryByText('session.live.thinking')).toBeNull();
    expect(screen.queryByText('session.does.run · pnpm test')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'session.worked' }));
    expect(screen.getByText('session.does.run · pnpm test')).toBeTruthy();
  });

  it('should open what a command printed, and say so when it is gone', async () => {
    const step = (callId: string): TimelineItem => ({ kind: 'tool', seq: 5, at: T0, turnId: 'turn9', callId, name: 'Bash', summary: callId, status: 'ok', hasOutput: true });
    await setup([step('c1'), step('c2')], {
      ...running,
      'GET /api/turns/turn9/steps/c1/output': { text: '3 tests passed', isCut: true, isLive: false },
      'GET /api/turns/turn9/steps/c2/output': failWith('expired'),
    });
    const [first, second] = screen.getAllByRole('button', { name: 'session.output.open' });

    fireEvent.click(first!);
    fireEvent.click(second!);
    await settle();

    expect(screen.getByRole('region', { name: 'session.output.label' }).textContent).toBe('3 tests passed');
    expect(screen.getByText('session.output.cut')).toBeTruthy();
    expect(screen.getByText('session.output.load_failed')).toBeTruthy();
  });

  it('should say how far each message of the owner is', async () => {
    const said = (seq: number, o: object): TimelineItem => ({ kind: 'message', seq, at: T0, message: message({ id: `m${seq}`, body: `m${seq}`, ...o }) });
    await setup([said(1, { deliveredTurn: 'turn1' }), said(2, { deliveredTurn: 'turn1', passed: 'sent' }), said(3, { deliveredTurn: 'turn9', passed: 'sent' }), said(4, {})], running);
    const states = screen.getAllByRole('article').map(article => /session\.receipt\.[a-z_]+/.exec(article.textContent!)![0]);
    expect(states).toEqual(['session.receipt.read', 'session.receipt.unsure', 'session.receipt.given', 'session.receipt.waiting_why']);
  });

  it('should show a question of a worker with its answer in one row, and the tasks below the message they came from', async () => {
    const goal = message({ id: 'goal', body: 'A login page' });
    const asked = message({ id: 'm2', sender: 'task:t1', sessionId: 's2', taskId: 't1', body: 'Which colour?\n\nQuestion id: q1' });
    const { daemon } = await setup([{ kind: 'message', seq: 1, at: T0, message: goal }, { kind: 'message', seq: 2, at: T0, message: asked }], {
      'GET /api/projects/p1/snapshot': snapshot({ sessions: [session()], roles: [role(), role({ name: 'frontend', title: 'Pixel' })], tasks: [task({ goalId: 'goal' })] }),
    });
    catchUp(daemon);
    const made = within(screen.getByRole('list', { name: 'session.goal_tasks' }));
    expect(made.getByRole('link').textContent).toContain('Pixel');
    expect(screen.getByText('session.talk.no_answer')).toBeTruthy();

    act(() => daemon.sendEvents(event(1001, 'question.answered', { question: question({ audience: 'lead', askedBy: 'task:t1', body: 'Which colour?', answer: 'Blue, as in the logo' }) })));
    await settle();
    fireEvent.click(screen.getByText('Blue, as in the logo').closest('button')!);
    expect(screen.getByText('Which colour?')).toBeTruthy();
    expect(screen.getByText('session.talk.about')).toBeTruthy();
  });

  it('should tell what the app reported in one line, with the task and the rest on request', async () => {
    const report = message({ sender: 'system', taskId: 't1', badge: 'needs_review', body: 'Task t1 is finished and waits for your review. Its title:\n> Search\nIts worker says:\n> Done' });
    const step: TimelineItem = { kind: 'tool', seq: 2, at: T0, turnId: 'turn1', callId: 'c1', name: 'mcp__orc__get_board', summary: '', status: 'failed' };
    await setup([{ kind: 'message', seq: 1, at: T0, message: report }, step], { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [session()], tasks: [task({ id: 't1', title: 'Search' })] }) });

    expect(screen.getByText('"Search" is finished and waits for your review.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'needs.open_task' }).getAttribute('href')).toBe('/projects/p1?task=t1');
    expect(screen.queryByText(/Its worker says/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'session.report_more' }));
    expect(screen.getByText(/Its worker says/)).toBeTruthy();
    expect(screen.getByText('session.tool.get_board')).toBeTruthy();
  });

  it('should open the picture that a step read, and leave the line alone once it is gone', async () => {
    const step = (callId: string, summary: string, o: object = {}): TimelineItem => ({ kind: 'tool', seq: 5, at: T0, turnId: 'turn9', callId, name: 'Read', summary, status: 'ok', ...o });
    await setup([step('c1', 'raw/sheet.png', { picture: { id: 'seen', type: 'image/png', bytes: 40 } }), step('c2', 'README.md')], running);
    expect(screen.getAllByRole('img')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'raw/sheet.png' }));
    expect(within(screen.getByRole('dialog', { name: 'raw/sheet.png' })).getByRole('img').getAttribute('src')).toBe('/api/pictures/seen');

    fireEvent.error(screen.getAllByRole('img')[0]!);
    await settle();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('session.does.read · raw/sheet.png')).toBeTruthy();
    expect(screen.getByText('session.does.read · README.md')).toBeTruthy();
  });

  it('should show a picture that the agent put into its message', async () => {
    await setup([{ kind: 'tool', seq: 5, at: T0, turnId: 'turn9', callId: 'c1', name: SHOWN_PICTURE, summary: 'The page', status: 'ok', picture: { id: 'shown', type: 'image/png', bytes: 40 } }]);
    expect(screen.getByRole('img', { name: 'The page' }).getAttribute('src')).toBe('/api/pictures/shown');
  });

  it('should show the pictures of a message, without an empty text beside them', async () => {
    const sent = message({ sessionId: null, body: '', pictures: [{ id: 'one', type: 'image/png', bytes: 40 }] });
    await setup([], { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [], leadSessionId: null, queuedMessages: [sent] }) });

    expect(screen.getByRole('img', { name: 'common.pictures.nth' }).getAttribute('src')).toBe('/api/pictures/one');
    // The pictures and the receipt, no bubble.
    expect(screen.getByRole('article').children).toHaveLength(2);
  });

  it('should show a message that waits for a session that does not exist yet', async () => {
    await setup([], { 'GET /api/projects/p1/snapshot': snapshot({ sessions: [], leadSessionId: null, queuedMessages: [message({ sessionId: null, body: 'First goal' })] }) });

    expect(screen.getByText('First goal')).toBeTruthy();
    expect(screen.getByText('session.receipt.waiting')).toBeTruthy();
  });

  it('should call every agent what the owner named it, with its provider', async () => {
    const accounts = [account(), account({ id: 'a2', alias: 'Private', provider: 'claude' })];
    const views = {
      roles: [role({ title: 'PonyTail123' }), role({ name: 'frontend', title: 'Pixel' })],
      tasks: [task()],
      sessions: [session(), session({ id: 's2', taskId: 't1', role: 'frontend', accountId: 'a2' })],
    };
    const answer = message({ id: 'm1', sender: 'lead', recipient: 'owner', body: 'Planned', badge: 'update' });
    const report = message({ id: 'm2', sender: 'task:t1', sessionId: 's2', taskId: 't1', body: 'Done', badge: 'update' });
    const order = message({ id: 'm3', sender: 'lead', recipient: 'task:t1', taskId: 't1', body: 'Use blue' });
    const answers = { 'GET /api/overview': overview({ accounts }), 'GET /api/projects/p1/snapshot': snapshot(views) };
    const { router } = await setup([{ kind: 'message', seq: 1, at: T0, message: answer }, { kind: 'message', seq: 2, at: T0, message: report }], {
      ...answers,
      'GET /api/sessions/s2/timeline': page([{ kind: 'message', seq: 3, at: T0, message: order }, textItem(4, { text: 'Blue it is' })]),
    });
    const names = () => screen.getAllByRole('article').map(article => article.getAttribute('aria-label'));

    expect(names()).toEqual(['PonyTail123 (Codex)', 'Pixel (Claude): Build the login form']);
    expect(screen.queryByText('session.badge.update')).toBeNull();

    await act(() => router.navigate('/projects/p1/sessions/s2'));
    await settle();
    expect(names()).toEqual(['PonyTail123 (Codex)', 'Pixel (Claude)']);
  });

  it('should copy a message as it was written', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText }, userAgent: '' });
    await setup([textItem(1, { text: '**bold** `code`' })]);

    fireEvent.click(screen.getByRole('button', { name: 'session.copy' }));
    await settle();

    expect(writeText).toHaveBeenCalledWith('**bold** `code`');
    expect(screen.getByRole('button', { name: 'session.copied' })).toBeTruthy();
  });

  it('should show the tokens of a goal below the message that began it', async () => {
    const said = (seq: number, id: string) => ({ kind: 'message' as const, seq, at: T0, message: message({ id, sender: 'owner', recipient: 'lead', body: id }) });
    await setup([said(1, 'first'), said(2, 'second')], {
      'GET /api/projects/p1/usage': { groups: [groupUsage()], goals: [{ messageId: 'first', title: 'first', groups: [groupUsage()] }] },
    });

    const total = screen.getByRole('button', { name: 'tokens.goal.summary' });
    expect(total.closest('article')!.textContent).toContain('first');
    fireEvent.click(total);
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('should decide an approval in place', async () => {
    const { daemon } = await setup([{ kind: 'approval', seq: 1, at: T0, approval: approval() }], { 'POST /api/approvals/ap1': { ok: true } });
    catchUp(daemon);
    expect(screen.getByText('pnpm install')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'needs.allow' }));
    await settle();
    expect(daemon.changes()).toEqual([{ call: 'POST /api/approvals/ap1', body: { decision: 'allow' } }]);

    act(() => daemon.sendEvents(event(1001, 'approval.resolved', { approvalId: 'ap1', status: 'allowed' })));
    await settle();
    expect(screen.getByText('needs.decided.allowed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'needs.allow' })).toBeNull();
  });
});
