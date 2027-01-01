import { afterEach, expect, it, vi } from 'vitest';
import { eventually, stopComputers } from '../link/testing/link-bench.ts';
import { addTask, hang, startWorkers, turnsOn, workOn } from '../link/testing/task-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

it('asks a worker for a to-do list only where it gets the tool for one', async () => {
  const { pc, mac, project } = await startWorkers({ slots: 1, lending: { slots: 1 } });
  for (const computer of [pc, mac]) computer.scripts.push(workOn('Job', ...hang));
  for (const title of ['Job 1', 'Job 2']) addTask(pc, project.id, title);
  await eventually('one on each', async () => turnsOn(pc).length === 1 && turnsOn(mac).length === 1);
  const asked = [pc, mac].map(computer => turnsOn(computer)[0]!.request).map(({ hasTodo, instructions }) => [hasTodo === true, instructions.includes('keep a to-do list')]);
  expect(asked).toEqual([[true, true], [false, false]]);
});
