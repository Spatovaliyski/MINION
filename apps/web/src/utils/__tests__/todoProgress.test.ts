import type { TodoList } from '@orc/contracts';
import { session, T0, task } from '../../testing/fixtures';
import { taskTodo, todoLine, todoProgress } from '../todoProgress';

const usage = { inputTokens: 1, cachedTokens: 2, cacheWriteTokens: 3, outputTokens: 4 };
const todo: TodoList = {
  turnId: 'turn1',
  steps: [
    { text: 'Read', state: 'done' },
    { text: 'Build', state: 'done' },
    { text: 'Write the tests', state: 'doing' },
    { text: 'Hand in', state: 'open' },
  ],
  usage,
};
const running = (id = 'turn1') => ({ runningTurn: { id, startedAt: T0 } });
const t = ((key: string, values: object) => `${key} ${Object.values(values).join('|')}`) as never;

describe('todoProgress', () => {
  it('should name the step that goes on and count the others', () => {
    const progress = todoProgress(session({ todo, ...running() }))!;

    expect(progress).toMatchObject({ done: 2, total: 4, current: { place: 3, text: 'Write the tests' }, usage });
    expect(todoLine(progress, t)).toBe('todo.line 3|4|Write the tests');
  });

  it('should have nothing that goes on once no turn runs', () => {
    const progress = todoProgress(session({ todo }))!;

    expect(progress.steps.map(({ state }) => state)).toEqual(['done', 'done', 'stopped', 'open']);
    expect(progress).toMatchObject({ current: null });
    expect(todoLine(progress, t)).toBe('todo.done 2|4');
  });

  it('should keep the list of a task for its next turn, and that of a conversation only for its own', () => {
    expect(todoProgress(session({ todo, taskId: 't1', ...running('turn2') }))).toMatchObject({ current: { place: 3 }, usage: null });
    expect(todoProgress(session({ todo, ...running('turn2') }))).toBeNull();
  });

  it('should be nothing without a list and for a session that is over', () => {
    for (const one of [undefined, session(running()), session({ todo, endedAt: T0 })]) expect(todoProgress(one)).toBeNull();
  });
});

describe('taskTodo', () => {
  const working = session({ id: 's2', taskId: 't1', todo, ...running() });

  it('should find the list of the agent that works on a task', () => {
    expect(taskTodo(task({ sessionId: 's2' }), [session(), working])).toMatchObject({ total: 4, current: { text: 'Write the tests' } });
  });

  it('should be nothing while no agent works on it', () => {
    expect(taskTodo(task({ sessionId: 's2' }), [{ ...working, runningTurn: null }])).toBeNull();
    expect(taskTodo(task({ sessionId: null }), [working])).toBeNull();
  });
});
