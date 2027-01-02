import { OrcError, type FromDaemon, type ToDaemon } from '@orc/contracts';
import { describe, expect, it, vi } from 'vitest';
import { serveParent } from './parent.ts';

const fakeParent = () => {
  const sent: FromDaemon[] = [];
  let message: (value: ToDaemon) => void = () => {};
  let gone: () => void = () => {};
  return {
    sent,
    send: (value: FromDaemon) => sent.push(value),
    onMessage: (listener: (value: ToDaemon) => void) => (message = listener),
    onGone: (listener: () => void) => (gone = listener),
    say: (value: ToDaemon) => message(value),
    leave: () => gone(),
  };
};

const fakeApp = () => ({ port: 4400, newLink: vi.fn(() => 'http://minion.localhost:4400/pair#code=abc'), working: () => ({ own: 1, others: ['PC'] }), stop: vi.fn(async () => {}) });

describe('serveParent', () => {
  it('says where it listens and who works, and hands out links', async () => {
    const parent = fakeParent();
    await serveParent(parent, async () => fakeApp(), vi.fn());
    parent.say({ type: 'link' });
    parent.say({ type: 'working' });

    expect(parent.sent).toEqual([
      { type: 'ready', port: 4400 },
      { type: 'link', url: 'http://minion.localhost:4400/pair#code=abc' },
      { type: 'working', now: { own: 1, others: ['PC'] } },
    ]);
  });

  it.each([
    ['asked to stop', (parent: ReturnType<typeof fakeParent>) => parent.say({ type: 'stop' })],
    ['the parent is gone', (parent: ReturnType<typeof fakeParent>) => parent.leave()],
  ])('stops the daemon once when %s', async (_, end) => {
    const parent = fakeParent();
    const app = fakeApp();
    const exit = vi.fn();
    await serveParent(parent, async () => app, exit);
    end(parent);
    end(parent);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));

    expect(app.stop).toHaveBeenCalledTimes(1);
  });

  it('stops right after the start when the parent left during it', async () => {
    const parent = fakeParent();
    const app = fakeApp();
    const exit = vi.fn();
    await serveParent(
      parent,
      async () => {
        parent.leave();
        return app;
      },
      exit,
    );
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));

    expect(parent.sent).toEqual([]);
  });

  it.each([
    [new OrcError('conflict', 'MINION is already running'), 'already_running'],
    [Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }), 'port_taken'],
    [new Error('broken'), 'other'],
  ])('says why it could not start: %o', async (error, reason) => {
    const parent = fakeParent();
    const exit = vi.fn();
    await serveParent(parent, async () => Promise.reject(error), exit);

    expect(parent.sent).toEqual([{ type: 'failed', reason, message: error.message }]);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
