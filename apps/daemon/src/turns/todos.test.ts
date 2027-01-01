import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAX_TODO_STEP_CHARS, MAX_TODO_STEPS, type Store, type TodoState, type TodoStep, type TurnOutcome } from '@orc/contracts';
import { openStore } from '@orc/db';
import { openTurnTodo, paceTodo, todoBytes } from './todos.ts';

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orc-todo-'));
  store = openStore(join(dir, 'test.db'));
  store.tx(w => {
    w.createAccount({ id: 'a1', alias: 'One', provider: 'claude', auth: 'subscription', homeDir: dir, sandbox: 'not_applicable', createdAt: 1 });
    w.createProject({ id: 'p1', name: 'Shop', rootPath: dir, baseBranch: 'main', config: { found: false, gates: [], hash: null, error: null }, createdAt: 1 });
    w.saveRole('p1', 'frontend', { title: 'Frontend', access: 'write', instructions: '', bindings: [] });
    w.createTask({ id: 't1', projectId: 'p1', role: 'frontend', title: 'Build', brief: 'Build it', acceptance: '', createdAt: 1 });
    w.createSession({ id: 'chat', projectId: 'p1', taskId: null, role: 'lead', accountId: 'a1', title: 'Chat', createdAt: 1 });
    w.createSession({ id: 'work', projectId: 'p1', taskId: 't1', role: 'frontend', accountId: 'a1', title: 'Work', createdAt: 1 });
  });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const steps = (...states: TodoState[]): TodoStep[] => states.map((state, i) => ({ text: `Step ${i + 1}`, state }));
const usage = (outputTokens: number) => ({ inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens });
const todoOf = (id: string) => store.read.sessionView(id)!.todo;
const open = (id: 'chat' | 'work', turnId = 'u1', everyMs = { steps: 60, usage: 60_000 }) => {
  const turn = openTurnTodo({ store, clock: () => 5, turnId, session: { id, taskId: id === 'work' ? 't1' : null }, onError: error => expect.unreachable(String(error)), everyMs });
  return {
    hear: (list: TodoStep[], used?: number) => turn.heard({ type: 'todo', steps: list, ...(used !== undefined && { usage: usage(used) }) }),
    end: (outcome: TurnOutcome) => store.tx(w => turn.close(w, outcome, 5)),
  };
};
const changes = () => {
  const seen = vi.fn();
  store.subscribe(events => events.forEach(({ type }) => type === 'session.updated' && seen()));
  return seen;
};

it('stores the first list at once, and of many in a moment only the last', async () => {
  const seen = changes();
  const { hear } = open('work');
  hear(steps('doing', 'open'));
  expect(todoOf('work')).toEqual({ turnId: 'u1', steps: steps('doing', 'open') });
  for (let i = 0; i < 200; i += 1) hear([{ text: `Number ${i}`, state: 'doing' }]);
  expect(seen).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(todoOf('work')!.steps).toEqual([{ text: 'Number 199', state: 'doing' }]));
  expect(seen).toHaveBeenCalledTimes(2);
});

it('waits longer when only the tokens have changed, and says nothing when nothing has', async () => {
  const seen = changes();
  const { hear, end } = open('work');
  hear(steps('doing'), 10);
  hear(steps('doing'), 10);
  hear(steps('doing'), 20);
  await sleep(150);
  expect(seen).toHaveBeenCalledTimes(1);
  // A changed step doesn't wait for that, and brings the tokens along.
  hear(steps('doing', 'open'), 30);
  expect(todoOf('work')).toEqual({ turnId: 'u1', steps: steps('doing', 'open'), usage: usage(30) });
  end('interrupted');
  expect(seen).toHaveBeenCalledTimes(2);
});

it.each([
  ['lists', { lists: 2, bytes: Infinity }],
  ['bytes', { lists: Infinity, bytes: 2 * todoBytes(steps('doing')) }],
])('passes no more on than its budget of %s, and still knows the last list', async (_, budget) => {
  const write = vi.fn();
  const pace = paceTodo({ write, onError: error => expect.unreachable(String(error)), everyMs: { steps: 0, usage: 0 }, budget });
  for (let i = 0; i < 5; i += 1) pace.heard({ type: 'todo', steps: steps('doing'), usage: usage(i) });
  await sleep(50);
  expect(write).toHaveBeenCalledTimes(2);
  expect(pace.close()).toEqual({ list: { type: 'todo', steps: steps('doing'), usage: usage(4) }, isWaiting: true });
});

it('keeps plain text of a limited length and number, without secrets', () => {
  const secret = `sk-ant-api03-${'a1B2'.repeat(20)}`;
  // The secret stands where the text is cut, so cutting first would leave its beginning.
  open('work').hear([{ text: `One\nline ${'x'.repeat(MAX_TODO_STEP_CHARS - 40)} ${secret}`, state: 'doing' }, { text: ' \n ', state: 'open' }, ...Array.from({ length: 90 }, () => steps('open')[0]!)]);
  const [first, ...others] = todoOf('work')!.steps;
  expect(first!.text).toMatch(/^One line x/);
  expect(first!.text.length).toBeLessThanOrEqual(MAX_TODO_STEP_CHARS);
  expect(first!.text).not.toContain('sk-ant');
  expect(others).toHaveLength(MAX_TODO_STEPS - 2);
});

it('keeps what is open when a turn is cut short, with what was still waiting', () => {
  for (const outcome of ['interrupted', 'error', 'limit'] as const) {
    const { hear, end } = open('work', outcome);
    hear(steps('doing', 'open'));
    hear(steps('done', 'doing'));
    end(outcome);
    expect(todoOf('work')).toEqual({ turnId: outcome, steps: steps('done', 'doing') });
  }
});

it('takes the list away when the work is handed in, when all is done and when the agent empties it', () => {
  const first = open('work');
  first.hear(steps('doing', 'open'));
  store.tx(w => w.updateTask('t1', { submission: { turnId: 'u1', summary: 'Done' } }, 5));
  first.end('ok');
  expect(todoOf('work')).toBeUndefined();

  const second = open('work', 'u2');
  second.hear(steps('done', 'done'));
  expect(todoOf('work')).toBeDefined();
  second.end('ok');
  expect(todoOf('work')).toBeUndefined();

  const third = open('work', 'u3');
  third.hear(steps('doing'));
  third.hear([]);
  third.end('interrupted');
  expect(todoOf('work')).toBeUndefined();
});

it('keeps the open list of a task through a turn that says nothing about it, but not that of a conversation', () => {
  for (const id of ['work', 'chat'] as const) {
    const first = open(id);
    first.hear(steps('done', 'open'));
    first.end('ok');
    expect(todoOf(id)).toBeDefined();
    open(id, 'u2').end('ok');
    expect([id, todoOf(id) !== undefined]).toEqual([id, id === 'work']);
  }
});
