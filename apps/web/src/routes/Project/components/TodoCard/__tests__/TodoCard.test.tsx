import { act, fireEvent, screen, within } from '@testing-library/react';
import type { SessionView, TodoList, TodoState } from '@orc/contracts';
import { openApp, settle } from '../../../../../testing/app';
import { approval, event, overview, session, snapshot, T0, task } from '../../../../../testing/fixtures';
import { installLayout } from '../../../../../testing/layout';
import { resetViewport, setViewport } from '../../../../../testing/viewport';

beforeEach(() => {
  installLayout();
  resetViewport();
  window.localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const USAGE = { inputTokens: 2000, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 500 };
const list = (...states: TodoState[]): TodoList => ({ turnId: 'turn1', steps: states.map((state, i) => ({ text: `Step ${i + 1}`, state })), usage: USAGE });
const runningTurn = { id: 'turn1', startedAt: T0 };
const working = (o: Partial<SessionView> = {}) => session({ id: 's2', taskId: 't1', role: 'frontend', runningTurn, ...o });

const open = async (shown: SessionView, more: Partial<Parameters<typeof snapshot>[0]> = {}) => {
  const views = { sessions: [shown], tasks: [task({ state: 'running', sessionId: 's2' })], ...more };
  return openApp('/projects/p1/sessions/s2', { 'GET /api/sessions/s2/timeline': { items: [], nextBefore: null, seq: 10 }, 'GET /api/overview': overview(views), 'GET /api/projects/p1/snapshot': snapshot(views) });
};
const card = () => screen.queryByRole('region', { name: 'todo.title' });
const steps = () => within(card()!).getAllByRole('listitem').map(item => item.textContent);
const toggle = () => within(card()!).queryByRole('button');

it('should show the steps of a worker, and change them without a reload', async () => {
  const { daemon } = await open(working({ todo: list('done', 'doing', 'open') }));
  expect(steps()).toEqual(['todo.state.done Step 1', 'todo.state.doing Step 2', 'todo.state.open Step 3']);
  expect(within(card()!).getAllByRole('status')).toHaveLength(1);
  expect(screen.getByText(/todo\.tokens/)).toBeTruthy();

  act(() => daemon.sendEvents(event(11, 'session.updated', { session: working({ todo: list('done', 'done', 'doing') }) })));
  await settle();
  expect(steps()).toEqual(['todo.state.done Step 1', 'todo.state.done Step 2', 'todo.state.doing Step 3']);
});

it('should have no step that goes on after the turn has ended, and go away with the list', async () => {
  const { daemon } = await open(working({ todo: list('done', 'doing') }));
  act(() => daemon.sendEvents(event(11, 'turn.ended', { turnId: 'turn1', sessionId: 's2', outcome: 'interrupted', reason: 'Stopped' })));
  await settle();
  expect(steps()).toEqual(['todo.state.done Step 1', 'todo.state.stopped Step 2']);
  expect(card()!.querySelector('[aria-current]')).toBeNull();
  expect(within(card()!).getByRole('status').textContent).toBe('');

  act(() => daemon.sendEvents(event(12, 'session.updated', { session: working({ runningTurn: null }) })));
  await settle();
  expect(card()).toBeNull();
});

it('should show no card and no tokens for an agent without a list', async () => {
  await open(working());
  expect(card()).toBeNull();
  expect(screen.getByText('session.live.thinking')).toBeTruthy();
  expect(screen.queryByText(/todo\./)).toBeNull();
});

it('should fold to the step that goes on, start folded on a phone, and remember each', async () => {
  setViewport(390);
  await open(working({ todo: list('done', 'doing') }));
  expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
  expect(toggle()!.textContent).toBe('Step 2todo.place');

  fireEvent.click(toggle()!);
  expect(steps()).toHaveLength(2);
  act(() => setViewport(1440));
  fireEvent.click(toggle()!);
  expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
  act(() => setViewport(390));
  expect(toggle()!.getAttribute('aria-expanded')).toBe('true');
});

it('should be one line while something waits for the owner', async () => {
  await open(working({ todo: list('done', 'doing') }), { approvals: [approval({ taskId: 't1', turnId: 'turn1' })] });
  // Hidden here, because jsdom's window is a low one: see `.asking` in Project.scss.
  expect(card()).toBeNull();
  const line = screen.getByRole('region', { name: 'todo.title', hidden: true });
  expect(line.querySelector('ol, button')).toBeNull();
  expect(line.textContent).toContain('Step 2');
});
