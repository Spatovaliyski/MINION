import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createQuitQuestion, type QuitQuestionParts } from './quitQuestion.ts';
import { createQuitting } from './quitting.ts';

class FakeWindow extends EventEmitter {
  isVisible = false;
}

/** As on a Mac: only a question in a window can be taken away, and then it counts as "Cancel". */
const setup = (page: FakeWindow | null) => {
  const own = new FakeWindow();
  const { promise: pressed, resolve: press } = Promise.withResolvers<{ response: number }>();
  const parts = {
    showMessageBox: vi.fn<QuitQuestionParts<FakeWindow>['showMessageBox']>((parent, { signal }) => {
      const takenAway = new Promise<{ response: number }>(resolve => parent && signal?.addEventListener('abort', () => resolve({ response: 1 })));
      return Promise.race([pressed, takenAway]);
    }),
    current: () => page,
    bringUp: vi.fn((window: FakeWindow) => void (window.isVisible = true)),
    open: vi.fn(() => own),
    close: vi.fn((window: FakeWindow) => void window.emit('closed')),
  };
  const quit = vi.fn();
  const quitting = createQuitting({ working: async () => ({ own: 1, others: [] }), ask: createQuitQuestion(parts), mayLeave: async () => true, quit });
  return { ...parts, own, press, quit, quitting };
};
const isAsked = ({ showMessageBox }: ReturnType<typeof setup>) => vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1));

describe('createQuitQuestion', () => {
  it('brings up a hidden window and asks in it, so that a shutdown can take the question away', async () => {
    const page = new FakeWindow();
    const bench = setup(page);
    const wanted = bench.quitting.want();
    await isAsked(bench);
    expect(bench.showMessageBox.mock.calls[0]![0]).toBe(page);
    expect(page.isVisible).toBe(true);
    bench.quitting.systemEnds();
    await wanted;
    expect(bench.quit).toHaveBeenCalledTimes(1);
    expect([bench.open.mock.calls.length, bench.close.mock.calls.length, page.listenerCount('closed')]).toEqual([0, 0, 0]);
  });

  it('opens a window for the question when there is none, and closes it again', async () => {
    const bench = setup(null);
    const wanted = bench.quitting.want();
    await isAsked(bench);
    expect(bench.showMessageBox.mock.calls[0]![0]).toBe(bench.own);
    expect(bench.own.isVisible).toBe(true);
    bench.quitting.systemEnds();
    await wanted;
    expect(bench.quit).toHaveBeenCalledTimes(1);
    expect(bench.close).toHaveBeenCalledExactlyOnceWith(bench.own);
  });

  it.each([
    ['quits on "Quit"', 0, 1],
    ['stays on "Cancel"', 1, 0],
  ])('%s', async (_, response, quits) => {
    const bench = setup(new FakeWindow());
    bench.press({ response });
    await bench.quitting.want();
    expect(bench.quit).toHaveBeenCalledTimes(quits);
  });

  it('stays when the window closes under the question, and can ask again', async () => {
    const page = new FakeWindow();
    const bench = setup(page);
    const wanted = bench.quitting.want();
    await isAsked(bench);
    page.emit('closed');
    await wanted;
    expect(bench.quit).not.toHaveBeenCalled();
    bench.press({ response: 0 });
    await bench.quitting.want();
    expect(bench.quit).toHaveBeenCalledTimes(1);
  });
});
