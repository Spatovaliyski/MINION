import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_REPOSITORY } from '@orc/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUpdates, type RelaunchAnswer } from './updates.ts';

const LONG_ENOUGH = 2 * 60_000;

/** As electron-updater says it while a release has only the files of another system. */
const noFile = () => Object.assign(new Error('Cannot find latest-mac.yml in the latest release artifacts'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });

const setup = ({ canInstall = true, isMac = false, answer = 'later' as RelaunchAnswer, agents = 0 } = {}) => {
  const listeners = new Map<string, (value: never) => void>();
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    currentVersion: { version: '0.2.0' },
    on: vi.fn((event: string, listener: (value: never) => void) => void listeners.set(event, listener)),
    checkForUpdates: vi.fn(async (): Promise<unknown> => ({ isUpdateAvailable: false })),
    quitAndInstall: vi.fn(),
  };
  const systemListeners = new Map<string, () => void>();
  const system = { on: vi.fn((event: string, listener: () => void) => void systemListeners.set(event, listener)) };
  const parts = {
    isWorking: vi.fn(async () => agents > 0),
    ask: vi.fn(async () => answer),
    mayLeave: vi.fn(async () => true),
    tell: vi.fn(),
    prepare: vi.fn(async () => {}),
    onFailed: vi.fn(),
    openDownload: vi.fn(),
    notify: vi.fn(),
    onChange: vi.fn(),
  };
  const updates = createUpdates({ ...parts, updater: updater as never, system: isMac ? (system as never) : null, canInstall });
  const emit = (event: string, value: unknown) => listeners.get(event)?.(value as never);
  const systemSays = (event: string) => systemListeners.get(event)?.();
  return { ...parts, updater, updates, emit, systemSays, found: () => emit(canInstall ? 'update-downloaded' : 'update-available', { version: '0.3.0' }) };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('createUpdates', () => {
  it('looks by itself, and says nothing when that fails', async () => {
    const { updates, updater, tell } = setup();
    updater.checkForUpdates.mockRejectedValue(new Error('offline'));
    updates.start();

    await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);

    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(tell).not.toHaveBeenCalled();
    expect(updates.state()).toEqual({ step: 'none' });
  });

  it('stops the agents’ daemon before it installs, and asks nothing when nobody works', async () => {
    const { updates, updater, found, prepare, ask } = setup();
    found();
    expect(updates.state()).toEqual({ step: 'ready', version: '0.3.0' });

    await updates.act();

    expect(ask).not.toHaveBeenCalled();
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(updater.quitAndInstall.mock.invocationCallOrder[0]!);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('stops nothing while the owner keeps something that is not saved, and can be asked again', async () => {
    const { updates, updater, found, prepare, mayLeave } = setup();
    found();
    mayLeave.mockResolvedValueOnce(false);

    await updates.act();
    expect(prepare).not.toHaveBeenCalled();
    expect(updates.state()).toEqual({ step: 'ready', version: '0.3.0' });

    await updates.act();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it.each([
    ['agents work', 2],
    ['nobody can tell', null],
  ])('leaves it to the owner when %s', async (_, agents) => {
    const { updates, updater, found, isWorking } = setup({ answer: 'no' });
    if (agents === null) isWorking.mockRejectedValue(new Error('no answer'));
    else isWorking.mockResolvedValue(true);
    found();

    await updates.act();
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);

    expect(updates.state().step).toBe('ready');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('waits until nobody has worked for a while', async () => {
    const { updates, updater, found, isWorking } = setup({ agents: 1 });
    found();
    await updates.act();
    expect(updates.state().step).toBe('waiting');

    // A moment between two turns.
    isWorking.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    isWorking.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('gives up waiting when the owner says no after all', async () => {
    const { updates, updater, found, ask, isWorking } = setup({ agents: 1 });
    found();
    await updates.act();
    ask.mockResolvedValue('no');

    await updates.act();
    isWorking.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH);

    expect(updates.state().step).toBe('ready');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('says so when the installer does not start, but keeps a failed download quiet', async () => {
    const { updates, updater, found, emit, onFailed } = setup();
    emit('error', new Error('connection lost'));
    expect(onFailed).not.toHaveBeenCalled();
    found();
    updater.quitAndInstall.mockImplementation(() => emit('error', new Error('blocked')));

    await updates.act();

    expect(onFailed).toHaveBeenCalledWith(expect.objectContaining({ message: 'blocked' }));
  });

  it('only leads to the download where the app cannot replace itself', async () => {
    const { updates, updater, found, openDownload } = setup({ canInstall: false });
    expect(updater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false });
    found();
    expect(updates.state()).toEqual({ step: 'available', version: '0.3.0' });

    await updates.act();

    expect(openDownload).toHaveBeenCalledWith('0.3.0');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('offers a relaunch on a Mac only once the system has accepted the download', async () => {
    const { updates, updater, found, systemSays } = setup({ isMac: true });
    found();
    expect(updates.state()).toEqual({ step: 'none' });

    systemSays('update-downloaded');
    expect(updates.state()).toEqual({ step: 'ready', version: '0.3.0' });

    await updates.act();
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('leads to the download when the Mac refuses it, also for the version after that', async () => {
    const { updates, updater, found, emit, systemSays, openDownload } = setup({ isMac: true });
    found();
    systemSays('error');
    expect(updates.state()).toEqual({ step: 'available', version: '0.3.0' });
    expect(updater.autoDownload).toBe(false);

    emit('update-available', { version: '0.4.0' });
    await updates.act();

    expect(openDownload).toHaveBeenCalledWith('0.4.0');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('answers a check that the owner asked for', async () => {
    const { updates, updater, tell } = setup();

    await updates.check();
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '0.3.0' } });
    await updates.check();
    updater.checkForUpdates.mockRejectedValue(new Error('offline'));
    await updates.check();
    updater.checkForUpdates.mockRejectedValue(new Error('No published versions on GitHub'));
    await updates.check();
    updater.checkForUpdates.mockRejectedValue(noFile());
    await updates.check();

    expect(tell.mock.calls).toEqual([
      [{ found: 'nothing', version: '0.2.0' }],
      [{ found: 'update', version: '0.3.0' }],
      [{ found: 'error', details: 'offline' }],
      [{ found: 'unpublished', details: 'No published versions on GitHub' }],
      [{ found: 'not_yet', details: noFile().message }],
    ]);
  });
});

describe('a newer version on a linked computer', () => {
  const MINUTE = 60_000;

  it('leads to one look at once and one notification when it is ready, however often it is said', async () => {
    const { updates, updater, found, notify } = setup();
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true });
    for (let i = 0; i < 100; i++) updates.hear('0.3.0');
    await vi.advanceTimersByTimeAsync(0);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();

    found();
    found();
    updates.hear('0.3.0');
    await vi.advanceTimersByTimeAsync(60 * MINUTE);

    expect(notify).toHaveBeenCalledExactlyOnceWith('0.3.0', true);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('is told of also when it was ready before, and nobody is told without a linked computer', async () => {
    const { updates, updater, found, notify } = setup();
    found();
    expect(notify).not.toHaveBeenCalled();
    updates.hear('0.3.0');
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledExactlyOnceWith('0.3.0', true);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('leads to few looks when versions are made up', async () => {
    const { updates, updater, notify } = setup();
    for (let i = 0; i < 1000; i++) {
      updates.hear(`99.0.${i}`);
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(updater.checkForUpdates.mock.calls.length).toBeLessThanOrEqual(2);
    expect(notify).not.toHaveBeenCalled();
  });

  it('is looked for again every ten minutes while the release has no file for this system', async () => {
    const { updates, updater, tell } = setup();
    updater.checkForUpdates.mockRejectedValue(noFile());
    updates.hear('0.3.0');
    await vi.advanceTimersByTimeAsync(29 * MINUTE);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);

    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true });
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(4);
    expect(tell).not.toHaveBeenCalled();
  });

  it('is looked for again after a failure only when it is said again, and not at once', async () => {
    const { updates, updater } = setup();
    updater.checkForUpdates.mockRejectedValue(new Error('offline'));
    updates.hear('0.3.0');
    await vi.advanceTimersByTimeAsync(MINUTE);
    updates.hear('0.3.0');
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });
});

describe('a release', () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');

  it('is looked for where the installers are published', () => {
    const [owner, repo] = APP_REPOSITORY.split('/');
    expect(read('electron-builder.yml')).toMatch(new RegExp(`provider: github\\s+owner: ${owner}\\s+repo: ${repo}\\s`));
  });

  it('has one version everywhere', () => {
    const { version } = JSON.parse(read('package.json')) as { version: string };
    expect(read('../daemon/src/version.ts')).toContain(`VERSION = '${version}'`);
  });
});
