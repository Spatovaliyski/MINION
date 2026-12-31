import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareGraph } from './graph.ts';
import { layoutInput } from './layout.ts';
import { startLayout } from './layoutJob.ts';

const input = () =>
  layoutInput(
    prepareGraph({ root: { id: 'r', label: 'R' }, nodes: ['a', 'b', 'c'].map(id => ({ id, label: id, group: 'g' })), edges: [] }),
    new Map(),
    1.5,
  );
const FakeWorker = (behaviour: (worker: Worker) => void) =>
  vi.fn(function (this: Worker) {
    Object.assign(this, { terminate: vi.fn(), postMessage: () => queueMicrotask(() => behaviour(this)) });
  });

afterEach(() => vi.unstubAllGlobals());

describe('startLayout', () => {
  it('uses the worker and ends it', async () => {
    const answer = new Float32Array([1, 2]);
    const Stub = FakeWorker(worker => worker.onmessage!({ data: answer } as MessageEvent));
    vi.stubGlobal('Worker', Stub);
    const result = await new Promise(done => startLayout(input(), done));
    expect(result).toBe(answer);
    expect((Stub.mock.contexts[0] as Worker).terminate).toHaveBeenCalledOnce();
  });

  it.each([
    ['there are no workers', undefined],
    ['the worker fails to load', FakeWorker(worker => worker.onerror!({ preventDefault: () => undefined } as ErrorEvent))],
    ['a policy forbids the worker', vi.fn(() => { throw new Error('blocked'); })],
  ])('works on the page when %s', async (_, Stub) => {
    vi.stubGlobal('Worker', Stub);
    const result = await new Promise<Float32Array>(done => startLayout(input(), done));
    expect(result).toHaveLength(8);
    expect(result.every(Number.isFinite)).toBe(true);
  });

  it('stays silent after it is cancelled', async () => {
    vi.stubGlobal('Worker', undefined);
    const done = vi.fn();
    startLayout(input(), done)();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(done).not.toHaveBeenCalled();
  });
});
