import { afterEach, expect, it, vi } from 'vitest';
import type { TodoStep } from '@orc/contracts';
import { eventually, stopComputers } from '../link/testing/link-bench.ts';
import { addTask, hang, startWorkers, turnsOn, workOn } from '../link/testing/task-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const steps = (first: TodoStep['state'], second: TodoStep['state']): TodoStep[] => [{ text: 'Read', state: first }, { text: 'Build', state: second }];

it.each([true, false])('gives a worker the rule and the tool for a to-do list on both computers, with the setting %s', async isOn => {
  const { pc, mac, project } = await startWorkers({ slots: 1, lending: { slots: 1 } });
  await pc.browser.call('updateProject', { params: { id: project.id }, body: { agentTodos: isOn } });
  const { promise: goesOn, resolve: goOn } = Promise.withResolvers<void>();
  for (const computer of [pc, mac]) {
    const later = { type: 'next' as const, steps: () => goesOn.then(() => []) };
    computer.scripts.push(workOn('Job', { type: 'todo', steps: steps('doing', 'open') }, later, { type: 'todo', steps: steps('done', 'doing') }, ...hang));
  }
  for (const title of ['Job 1', 'Job 2']) addTask(pc, project.id, title);
  await eventually('one on each', async () => turnsOn(pc).length === 1 && turnsOn(mac).length === 1);
  const asked = [pc, mac].map(computer => turnsOn(computer)[0]!.request).map(({ hasTodo, instructions }) => [hasTodo === true, instructions.includes('keep a to-do list')]);
  expect(asked).toEqual([[isOn, isOn], [isOn, isOn]]);

  const sessions = () => pc.app.store.read.sessionViews({ projectId: project.id, archived: false }).filter(({ taskId }) => taskId !== null);
  const shown = (wanted: TodoStep[]) => eventually('the lists', async () => sessions().length === 2 && sessions().every(({ todo }) => JSON.stringify(todo?.steps) === JSON.stringify(wanted)));
  if (isOn) await shown(steps('doing', 'open'));
  goOn();
  if (isOn) return void (await shown(steps('done', 'doing')));
  await eventually('both to say something', async () => JSON.stringify(sessions().map(({ id }) => pc.app.store.read.timeline(id, { limit: 50 }))).split('Ready').length > 2);
  expect(sessions().map(({ todo }) => todo)).toEqual([undefined, undefined]);
});
