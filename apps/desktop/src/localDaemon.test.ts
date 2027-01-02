import { describe, expect, it, vi } from 'vitest';
import type { Daemon } from './daemonClient.ts';
import { localDaemon } from './localDaemon.ts';

const fakeDaemon = () => {
  let finish = () => {};
  const stopped = new Promise<void>(resolve => (finish = resolve));
  const daemon: Daemon = { port: 1, newLink: async () => '', working: async () => ({ own: 2, others: [] }), stop: vi.fn(() => stopped) };
  return { daemon, finish: () => finish() };
};

describe('localDaemon', () => {
  it('starts only one, however often it is asked while starting', async () => {
    const start = vi.fn(async () => fakeDaemon().daemon);
    const local = localDaemon(start, vi.fn());

    const [first, second] = await Promise.all([local.get(), local.get()]);

    expect(first).toBe(second);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('stays active until the stop is done, and only then starts the next', async () => {
    const one = fakeDaemon();
    const start = vi.fn().mockResolvedValueOnce(one.daemon).mockResolvedValue(fakeDaemon().daemon);
    const local = localDaemon(start, vi.fn());
    await local.get();

    const stop = local.stop();
    const next = local.get();
    await Promise.resolve();

    expect(local.isActive()).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    one.finish();
    await Promise.all([stop, next]);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('stops one that is still starting', async () => {
    const one = fakeDaemon();
    const local = localDaemon(async () => one.daemon, vi.fn());

    const started = local.get();
    const stop = local.stop();
    one.finish();
    await Promise.all([started, stop]);

    expect(one.daemon.stop).toHaveBeenCalled();
    expect(local.isActive()).toBe(false);
  });

  it('counts the working agents only while there is a daemon', async () => {
    const local = localDaemon(async () => fakeDaemon().daemon, vi.fn());

    expect(await local.working()).toEqual({ own: 0, others: [] });
    await local.get();
    expect(await local.working()).toEqual({ own: 2, others: [] });
  });

  it('tries again after a failed start', async () => {
    const start = vi.fn().mockRejectedValueOnce(new Error('port taken')).mockResolvedValue(fakeDaemon().daemon);
    const local = localDaemon(start, vi.fn());

    await expect(local.get()).rejects.toThrow('port taken');
    expect(local.isActive()).toBe(false);
    await expect(local.get()).resolves.toMatchObject({ port: 1 });
  });

  it('forgets one that crashed', async () => {
    let crash: (details: string) => void = () => {};
    const onCrash = vi.fn();
    const local = localDaemon(async given => {
      crash = given;
      return fakeDaemon().daemon;
    }, onCrash);
    await local.get();

    crash('gone');

    expect(local.isActive()).toBe(false);
    expect(onCrash).toHaveBeenCalledWith('gone');
  });
});
