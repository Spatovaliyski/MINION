import { statSync } from 'node:fs';
import path from 'node:path';
import type { Dialog, IpcMain } from 'electron';
import { askingPage, type Minion } from './senders.ts';

export interface FolderPickerParts {
  ipcMain: Pick<IpcMain, 'handle'>;
  dialog: Pick<Dialog, 'showOpenDialog'>;
  /** Null while there is no page of MINION to work with. */
  minion(): Minion | null;
}

/** What the owner has typed so far may be no folder. Then the system starts where it was the last time. */
const existing = (start: unknown): string | undefined =>
  typeof start === 'string' && path.isAbsolute(start) && statSync(start, { throwIfNoEntry: false })?.isDirectory() ? start : undefined;

/** The system's own window to choose a folder, for the page. */
export const createFolderPicker = ({ ipcMain, dialog, minion }: FolderPickerParts): void => {
  let isOpen = false;

  ipcMain.handle('page:folder', async (event, start: unknown): Promise<string | null> => {
    const asking = askingPage(event, minion());
    // The folders of this computer mean nothing to a MINION on another one, and are none of its business.
    if (!asking || asking.isRemote || isOpen) return null;
    isOpen = true;
    try {
      const defaultPath = existing(start);
      const { canceled, filePaths } = await dialog.showOpenDialog(asking.window, { properties: ['openDirectory', 'createDirectory'], ...(defaultPath !== undefined && { defaultPath }) });
      return canceled ? null : (filePaths[0] ?? null);
    } finally {
      isOpen = false;
    }
  });
};
