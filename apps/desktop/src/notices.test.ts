import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DesktopNotice } from '@orc/contracts';
import type { IpcMain } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createNotices, type NoticeParts } from './notices.ts';

const ORIGIN = 'http://orchestrator.localhost:4400';
const NOTICE: DesktopNotice = { title: 'A task stopped', body: 'shop', tag: 'task:t1', to: '/projects/p1/board?task=t1' };

const setup = ({ isSupported = true, outcome = 'show' as 'show' | 'failed' } = {}) => {
  const made: FakeNotification[] = [];
  class FakeNotification {
    static isSupported = () => isSupported;
    readonly handlers = new Map<string, () => void>();
    readonly options: unknown;
    constructor(options: unknown) {
      this.options = options;
      made.push(this);
    }
    on(name: string, handler: () => void) {
      this.handlers.set(name, handler);
    }
    once = this.on;
    show() {
      this.handlers.get(outcome)?.();
    }
  }
  const handled = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  const contents = { send: vi.fn() };
  const found = { window: { webContents: contents } as never, origin: ORIGIN, isRemote: false };
  const parts = {
    ipcMain: { handle: (channel: string, handler: Parameters<IpcMain['handle']>[1]) => void handled.set(channel, handler) },
    Notification: FakeNotification as never,
    minion: vi.fn<NoticeParts['minion']>(() => found),
    show: vi.fn(),
  };
  createNotices(parts);
  const event = { sender: contents, senderFrame: { url: `${ORIGIN}/`, parent: null as object | null } };
  const notify = async (notice: unknown = NOTICE, from: unknown = event) => (await handled.get('page:notify')!(from as never, notice)) as boolean;
  return { ...parts, found, contents, event, made, notify };
};

describe('createNotices', () => {
  it('shows what the page words, and brings the window up at that place when it is pressed', async () => {
    const notices = setup();

    expect(await notices.notify()).toBe(true);
    expect(notices.made[0]!.options).toEqual({ id: 'task:t1', title: 'A task stopped', body: 'shop' });
    expect(notices.show).not.toHaveBeenCalled();

    notices.made[0]!.handlers.get('click')!();
    expect(notices.show).toHaveBeenCalledTimes(1);
    expect(notices.contents.send).toHaveBeenCalledWith('page:open', '/projects/p1/board?task=t1');
  });

  it('only brings the window up when it shows another computer by then', async () => {
    const notices = setup();
    await notices.notify();
    notices.minion.mockReturnValue({ ...notices.found, origin: 'https://other.local' });

    notices.made[0]!.handlers.get('click')!();

    expect(notices.show).toHaveBeenCalledTimes(1);
    expect(notices.contents.send).not.toHaveBeenCalled();
  });

  it('refuses a frame, another site and an address outside the app', async () => {
    const notices = setup();

    expect(await notices.notify(NOTICE, { ...notices.event, senderFrame: { url: `${ORIGIN}/`, parent: {} } })).toBe(false);
    expect(await notices.notify(NOTICE, { ...notices.event, senderFrame: { url: 'https://evil.example/', parent: null } })).toBe(false);
    for (const to of ['https://evil.example', '//evil.example', '/\\evil.example']) expect(await notices.notify({ ...NOTICE, to })).toBe(false);
    expect(await notices.notify({ title: 'No body' })).toBe(false);
    expect(notices.made).toEqual([]);
  });

  it('says so when the system does not show it', async () => {
    expect(await setup({ isSupported: false }).notify()).toBe(false);
    expect(await setup({ outcome: 'failed' }).notify()).toBe(false);
  });
});

describe('the app id', () => {
  it('is the one the installer puts on the Start menu shortcut, without which Windows shows nothing', () => {
    const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');

    const installed = /^appId: (\S+)/m.exec(read('electron-builder.yml'))?.[1];

    expect(installed).toBeTruthy();
    expect(read('src/main.ts')).toContain(`const APP_ID = '${installed}';`);
  });
});
