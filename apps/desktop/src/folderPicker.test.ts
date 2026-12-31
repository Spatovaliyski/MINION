import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IpcMain } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createFolderPicker, type FolderPickerParts } from './folderPicker.ts';

const ORIGIN = 'http://orchestrator.localhost:4400';

const setup = () => {
  let handler: Parameters<IpcMain['handle']>[1];
  const contents = {};
  const window = { webContents: contents } as never;
  const minion = vi.fn<FolderPickerParts['minion']>(() => ({ window, origin: ORIGIN, isRemote: false }));
  const showOpenDialog = vi.fn(async (..._args: unknown[]) => ({ canceled: false, filePaths: ['/code/shop'] }));
  createFolderPicker({ ipcMain: { handle: (_channel, given) => void (handler = given) }, dialog: { showOpenDialog: showOpenDialog as never }, minion });
  const event = { sender: contents, senderFrame: { url: `${ORIGIN}/`, parent: null } };
  const choose = (start?: unknown, from: unknown = event) => handler(from as never, start) as Promise<string | null>;
  return { choose, minion, showOpenDialog, window, contents };
};

describe('createFolderPicker', () => {
  it('answers with the folder that was chosen, or null when the owner cancels', async () => {
    const { choose, showOpenDialog, window } = setup();
    expect(await choose()).toBe('/code/shop');
    expect(showOpenDialog).toHaveBeenCalledWith(window, { properties: ['openDirectory', 'createDirectory'] });

    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await choose()).toBeNull();
  });

  it('starts in the folder that was typed, if there is one', async () => {
    const { choose, showOpenDialog } = setup();
    for (const start of [tmpdir(), path.join(tmpdir(), 'no such folder here'), 'code', 7]) await choose(start);
    expect(showOpenDialog.mock.calls.map(([, options]) => (options as { defaultPath?: string }).defaultPath)).toEqual([tmpdir(), undefined, undefined, undefined]);
  });

  it('refuses the page of another computer, another site and a frame', async () => {
    const { choose, minion, showOpenDialog, window, contents } = setup();
    expect(await choose(undefined, { sender: contents, senderFrame: { url: 'https://example.com/', parent: null } })).toBeNull();
    expect(await choose(undefined, { sender: contents, senderFrame: { url: `${ORIGIN}/`, parent: {} } })).toBeNull();
    minion.mockReturnValue({ window, origin: ORIGIN, isRemote: true });
    expect(await choose()).toBeNull();
    expect(showOpenDialog).not.toHaveBeenCalled();
  });

  it('opens one window at a time', async () => {
    const { choose, showOpenDialog } = setup();
    const first = choose();
    expect(await choose()).toBeNull();
    expect(await first).toBe('/code/shop');
    expect(showOpenDialog).toHaveBeenCalledTimes(1);
    await choose();
    expect(showOpenDialog).toHaveBeenCalledTimes(2);
  });
});
