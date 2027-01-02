import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { account, approval, event, levels, model, overview, project, push, role, session, snapshot, T0, task, textItem } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';

beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const LIST = 'GET /api/projects/p1/sessions';
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

describe('an archived session', () => {
  const archived = session({ id: 's0', title: 'Prices', endedAt: T0, archivedAt: T0 });
  const answers = {
    'GET /api/sessions/s0/timeline': { items: [textItem(3)], nextBefore: null, seq: 10 },
    [LIST]: ({ url }: { url: URL }) => ({ sessions: url.searchParams.get('archived') === 'true' ? [archived] : [] }),
  };

  it('should have its title and the name of its agent, although no snapshot lists it', async () => {
    await openApp('/projects/p1/sessions/s0', answers);

    expect(heading()).toBe('Prices');
    expect(screen.getByRole('article', { name: 'session.lead (Codex)' })).toBeTruthy();
    expect(screen.getByText('composer.ended')).toBeTruthy();
  });

  it('should still open when the list cannot be read', async () => {
    await openApp('/projects/p1/sessions/s0', { ...answers, [LIST]: () => new Response('', { status: 500 }) });

    expect(heading()).toBe('session.earlier');
    expect(screen.getByText('text 3')).toBeTruthy();
  });
});

it('should show how full the Manager chat is, and start a new one from the menu, with no button for it in the chat itself', async () => {
  const sessions = [session({ context: { used: 50_000, window: 200_000 } })];
  const { daemon } = await openApp('/projects/p1', {
    'GET /api/overview': overview({ sessions }),
    'GET /api/projects/p1/snapshot': snapshot({ sessions }),
    'POST /api/projects/p1/lead/new-session': { ok: true },
  });
  expect(screen.getByRole('button', { name: 'session.context.meter' })).toBeTruthy();

  expect(within(screen.getByRole('main')).queryByRole('button', { name: /new_chat/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'session.menu' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'session.new_chat' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'session.new_chat' }));
  await settle();

  expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/projects/p1/lead/new-session']);
  expect(screen.queryByRole('dialog')).toBeNull();
  // Ready to write the first message of the new chat.
  act(() => daemon.sendEvents(event(11, 'session.updated', { session: session({ endedAt: T0 }) })));
  await settle();
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'composer.label' }));
});

it('should say that the Manager waits for its workers, without warning that nothing runs', async () => {
  const sessions = [session(), session({ id: 's2', taskId: 't1', role: 'frontend', runningTurn: { id: 'turn2', startedAt: T0 } })];
  const tasks = [task({ state: 'running', sessionId: 's2' })];
  await openApp('/projects/p1', { 'GET /api/overview': overview({ sessions, tasks }), 'GET /api/projects/p1/snapshot': snapshot({ sessions, tasks }) });

  expect(within(screen.getByRole('region', { name: 'plan.label' })).getByText('plan.going.agents')).toBeTruthy();
  expect(screen.queryByText('composer.hint.idle_lead')).toBeNull();
});

it('should have a request to push in the Manager chat', async () => {
  const { list, headSha, remote } = push();
  const approvals = [approval({ turnId: null, title: 'Push main to GitHub', detail: { kind: 'push', headSha: headSha!, remote: remote!, why: 'manager', reason: null, ...list } })];
  await openApp('/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ approvals }) });
  expect(within(screen.getByRole('main')).getByRole('group', { name: 'Push main to GitHub' })).toBeTruthy();
});

it.each([
  ['verifying', 'plan.going.checks'],
  ['merging', 'plan.going.merges'],
] as const)('should say in the chat, the side bar and the top bar that a task is %s', async (state, words) => {
  const sessions = [session(), session({ id: 's2', taskId: 't1', role: 'frontend' })];
  const tasks = [task({ state, sessionId: 's2' }), task({ id: 't2', title: 'Test it', wait: [{ code: 'dependency', text: 'Waits for "Build the login form"', until: null }] })];
  const { container } = await openApp('/projects/p1', { 'GET /api/overview': overview({ sessions, tasks }), 'GET /api/projects/p1/snapshot': snapshot({ sessions, tasks }) });

  const plan = within(screen.getByRole('region', { name: 'plan.label' }));
  expect(plan.getByText(words).parentElement!.querySelector('.spin')).toBeTruthy();
  expect(plan.getAllByText('plan.since').length).toBeGreaterThan(0);
  expect(screen.queryByText('composer.hint.idle_lead')).toBeNull();
  const side = within(screen.getByRole('navigation', { name: 'sidebar.projects' }));
  expect(side.getByTitle(words).querySelector('.spin')).toBeTruthy();
  expect(within(side.getByRole('link', { name: /Build the login form/ })).getByTitle(/task\.status/).querySelector('.spin')).toBeTruthy();
  expect(container.querySelector('header .more')!.textContent).toContain(`task.progress_more.${state === 'merging' ? 'merging' : 'checking'}`);
});

it('should not claim that anything runs while the PC is away', async () => {
  const sessions = [session(), session({ id: 's2', taskId: 't1', role: 'frontend' })];
  const tasks = [task({ state: 'verifying', sessionId: 's2' })];
  const { daemon, container } = await openApp('/projects/p1', { 'GET /api/overview': overview({ sessions, tasks }), 'GET /api/projects/p1/snapshot': snapshot({ sessions, tasks }) });
  expect(container.querySelector('.spin')).toBeTruthy();

  daemon.answers['GET /api/auth/me'] = () => new Response('', { status: 502 });
  act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));
  await settle();

  expect(screen.getByText('plan.away')).toBeTruthy();
  expect(screen.queryByText('plan.going.checks')).toBeNull();
  expect(screen.queryByText('plan.since')).toBeNull();
  expect(container.querySelector('.spin')).toBeNull();
});

it('should have a merge that waits for the owner in the Manager chat, with the way to its changes', async () => {
  const tasks = [task({ state: 'merging', headSha: 'a'.repeat(40) })];
  const approvals = [approval({ turnId: null, taskId: 't1', title: 'Merge it', detail: { kind: 'merge', headSha: 'a'.repeat(40), recommendation: null } })];
  await openApp('/projects/p1', {
    'GET /api/overview': overview({ tasks, approvals }),
    'GET /api/projects/p1/snapshot': snapshot({ tasks, approvals }),
    'GET /api/tasks/t1': { task: tasks[0], acceptance: '', baseSha: null, submissionSummary: null, report: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [] },
    'GET /api/tasks/t1/diff': { baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40), files: [], patch: '', nextCursor: null, flags: [] },
  });

  expect(screen.getByRole('button', { name: 'needs.approve_merge' })).toBeTruthy();
  fireEvent.click(within(screen.getByRole('group', { name: 'Merge it' })).getByRole('link', { name: 'needs.open_changes' }));
  await settle();

  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'taskPanel.view.changes' }).checked).toBe(true);
});

it('should not call a session ended that never existed', async () => {
  await openApp('/projects/p1/sessions/nope', { [LIST]: { sessions: [] } });

  expect(screen.getByText('session.not_found')).toBeTruthy();
  expect(screen.queryByText('composer.ended')).toBeNull();
});

it('should say what the running turn was started with, and a change of the team only from the next turn on', async () => {
  const accounts = [account({ models: [model('opus', 'Opus 5.6', { efforts: levels('low', 'high') }), model('haiku', 'Haiku 5.5', { efforts: [] })] })];
  const lead = (chosen: string, effort?: string) => role({ name: 'lead', bindings: [{ accountId: 'a1', rank: 0, model: chosen, effort }] });
  const sessions = [session({ setup: { model: 'opus', effort: 'high' }, runningTurn: { id: 'turn1', startedAt: T0 } })];
  const { daemon } = await openApp('/projects/p1', { 'GET /api/overview': overview({ sessions, accounts }), 'GET /api/projects/p1/snapshot': snapshot({ sessions, roles: [lead('opus', 'high')] }) });
  const facts = () => [...document.querySelectorAll('.model')];
  const send = (...events: Parameters<typeof daemon.sendEvents>) => act(() => daemon.sendEvents(...events));
  expect(facts()).toHaveLength(1);
  const before = facts()[0]!.textContent;

  send(event(11, 'roles.updated', { projectId: 'p1', roles: [lead('haiku')], direct: null }));
  await settle();
  expect(facts()[0]!.textContent).toBe(before);

  send(
    event(12, 'turn.ended', { turnId: 'turn1', sessionId: 's1', outcome: 'ok' }),
    event(13, 'turn.started', { turnId: 'turn2', sessionId: 's1', taskId: null, accountId: 'a1', messageIds: [], setup: { model: 'haiku', effort: null } }),
  );
  await settle();
  expect(facts()[0]!.textContent).toBe('Haiku 5.5');
});

it('should not pretend to watch a turn while the PC is away', async () => {
  const sessions = [session({ runningTurn: { id: 'turn1', startedAt: T0 } })];
  const { daemon } = await openApp('/projects/p1', {
    'GET /api/overview': overview({ sessions }),
    'GET /api/projects/p1/snapshot': snapshot({ sessions }),
  });
  const header = within(screen.getByRole('banner'));
  expect(screen.getByText('session.live.thinking')).toBeTruthy();
  expect(header.getByText('session.subtitle')).toBeTruthy();

  daemon.answers['GET /api/auth/me'] = () => new Response('', { status: 502 });
  act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));
  await settle();

  expect(screen.getByText('connection.offline_banner')).toBeTruthy();
  expect(screen.queryByText('session.live.thinking')).toBeNull();
  expect(header.queryByText('session.subtitle')).toBeNull();
  // As the name before the tabs and as all that is still known about the chat.
  expect(header.getAllByText('demo')).toHaveLength(2);
});

it('should stop the spinners of tool calls while the PC is away', async () => {
  const items = [{ kind: 'tool', seq: 5, at: T0, turnId: 'turn1', callId: 'c1', name: 'Read', summary: 'README.md', status: 'running' }];
  const { daemon } = await openApp('/projects/p1', { 'GET /api/sessions/s1/timeline': { items, nextBefore: null, seq: 10 } });
  expect(screen.queryByText('session.step_status.offline')).toBeNull();

  daemon.answers['GET /api/auth/me'] = () => new Response('', { status: 502 });
  act(() => daemon.sockets()[0]!.onclose!({ code: 1006 }));
  await settle();

  expect(screen.getByText('session.step_status.offline')).toBeTruthy();
});

it('should give the reason of a stopped turn as its own sentence', async () => {
  const items = [{ kind: 'turn', seq: 5, at: T0, turnId: 'turn1', state: 'interrupted', reason: 'Stopped by the owner' }];
  await openApp('/projects/p1', { 'GET /api/sessions/s1/timeline': { items, nextBefore: null, seq: 10 } });

  expect(screen.getByText('Stopped by the owner')).toBeTruthy();
});

describe('who reviews', () => {
  it('should not be chosen in the chat, which still says who approves merges', async () => {
    const { daemon } = await openApp('/projects/p1');
    expect(screen.queryByRole('switch')).toBeNull();

    act(() => daemon.sendEvents(event(11, 'project.updated', { project: project({ mergePolicy: 'lead', leadReviews: false }) })));
    await settle();
    // Not "The Manager approves merges", while the owner reviews.
    expect(screen.getByText(/composer\.policy\.yours/)).toBeTruthy();
  });
});
