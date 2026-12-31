import type { DesktopMenuState } from '@orc/contracts';
import type { IpcMain } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createPageMenu, type PageMenuParts } from './pageMenu.ts';
import { texts } from './texts.ts';

const ORIGIN = 'https://pc.local:4337';

const setup = ({ isRemote = false, isYes = true, startsAtSignIn = false as boolean | null } = {}) => {
  const handled = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  let level = 0;
  const contents = {
    reload: vi.fn(),
    getZoomLevel: () => level,
    setZoomLevel: vi.fn((next: number) => (level = next)),
  };
  const found = { window: { webContents: contents } as never, origin: ORIGIN, isRemote };
  const parts = {
    ipcMain: { handle: (channel: string, handler: Parameters<IpcMain['handle']>[1]) => void handled.set(channel, handler) },
    minion: vi.fn<PageMenuParts['minion']>(() => found),
    connect: vi.fn(),
    useThisComputer: vi.fn(),
    openInBrowser: vi.fn(),
    updates: { state: () => ({ step: 'ready' as const, version: '0.3.0' }), check: vi.fn(async () => {}), act: vi.fn(async () => {}) },
    startsAtSignIn: () => startsAtSignIn,
    setStartsAtSignIn: vi.fn(),
    quit: vi.fn(),
    ask: vi.fn<PageMenuParts['ask']>(async () => isYes),
  };
  createPageMenu(parts);
  const event = { sender: contents, senderFrame: { url: `${ORIGIN}/projects/p1`, parent: null as object | null } };
  const act = async (action: unknown, from: unknown = event) => void (await handled.get('page:act')!(from as never, action));
  const state = (from: unknown = event) => handled.get('page:menu')!(from as never) as DesktopMenuState | null;
  return { ...parts, contents, event, act, state };
};

describe('createPageMenu', () => {
  it('tells the page of this computer what it can set', () => {
    expect(setup().state()).toEqual({ isRemote: false, startsAtSignIn: false, update: { step: 'ready', version: '0.3.0' } });
  });

  it('keeps this computer’s settings from the page of another one', async () => {
    const menu = setup({ isRemote: true });

    await menu.act('startAtSignIn');

    expect(menu.state()).toMatchObject({ isRemote: true, startsAtSignIn: null });
    expect(menu.setStartsAtSignIn).not.toHaveBeenCalled();
  });

  it('turns starting at sign-in on for the page of this computer, but not where it cannot be set', async () => {
    const menu = setup();
    const unpackaged = setup({ startsAtSignIn: null });

    await menu.act('startAtSignIn');
    await unpackaged.act('startAtSignIn');

    expect(menu.setStartsAtSignIn).toHaveBeenCalledWith(true);
    expect(unpackaged.setStartsAtSignIn).not.toHaveBeenCalled();
  });

  it('asks the owner before another computer’s page starts the agents here', async () => {
    const refused = setup({ isRemote: true, isYes: false });
    const agreed = setup({ isRemote: true });

    await refused.act('useThisComputer');
    await agreed.act('useThisComputer');

    expect(refused.useThisComputer).not.toHaveBeenCalled();
    expect(agreed.ask).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ message: texts.useThisQuestion }));
    expect(agreed.useThisComputer).toHaveBeenCalledTimes(1);
  });

  it('asks before another computer’s page quits, and not before the own one does', async () => {
    const remote = setup({ isRemote: true, isYes: false });
    const here = setup();

    await remote.act('quit');
    await here.act('quit');

    expect(remote.quit).not.toHaveBeenCalled();
    expect(here.ask).not.toHaveBeenCalled();
    expect(here.quit).toHaveBeenCalledTimes(1);
  });

  it('asks before another computer’s page updates this app, and not before the own one does', async () => {
    const remote = setup({ isRemote: true, isYes: false });
    const here = setup();

    await remote.act('update');
    await here.act('update');

    expect(remote.updates.act).not.toHaveBeenCalled();
    expect(here.ask).not.toHaveBeenCalled();
    expect(here.updates.act).toHaveBeenCalledTimes(1);
  });

  it('opens the browser only for the page of this computer', async () => {
    const remote = setup({ isRemote: true });
    const here = setup();

    await remote.act('openInBrowser');
    await here.act('openInBrowser');

    expect(remote.openInBrowser).not.toHaveBeenCalled();
    expect(here.openInBrowser).toHaveBeenCalledTimes(1);
  });

  it('asks one question at a time', async () => {
    const menu = setup({ isRemote: true });

    await Promise.all([menu.act('quit'), menu.act('quit'), menu.act('useThisComputer')]);

    expect(menu.ask).toHaveBeenCalledTimes(1);
    expect(menu.quit).toHaveBeenCalledTimes(1);
  });

  it('drops a yes that arrives after the window moved on', async () => {
    const menu = setup({ isRemote: true });
    menu.ask.mockImplementation(async () => {
      menu.minion.mockReturnValue(null);
      return true;
    });

    await menu.act('quit');

    expect(menu.quit).not.toHaveBeenCalled();
  });

  it('reloads, connects and zooms, between sizes that can still be read', async () => {
    const menu = setup({ isRemote: true });

    await menu.act('reload');
    await menu.act('connect');
    for (let step = 0; step < 10; step++) await menu.act('zoomIn');
    expect(menu.contents.getZoomLevel()).toBe(3);
    for (let step = 0; step < 20; step++) await menu.act('zoomOut');
    expect(menu.contents.getZoomLevel()).toBe(-3);
    await menu.act('zoomReset');

    expect(menu.contents.getZoomLevel()).toBe(0);
    expect(menu.contents.reload).toHaveBeenCalledTimes(1);
    expect(menu.connect).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a frame, another site, another window or an unknown action', async () => {
    const menu = setup();
    const senders = [
      { ...menu.event, senderFrame: { ...menu.event.senderFrame, parent: {} } },
      { ...menu.event, senderFrame: { ...menu.event.senderFrame, url: 'https://elsewhere.example/' } },
      { ...menu.event, sender: {} },
    ];

    for (const from of senders) {
      await menu.act('quit', from);
      expect(menu.state(from)).toBeNull();
    }
    await menu.act('__proto__');
    await menu.act(7);

    expect(menu.quit).not.toHaveBeenCalled();
  });
});
