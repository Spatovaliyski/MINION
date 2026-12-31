import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';

/** The window with MINION, and the site it shows. */
export interface Minion {
  window: BrowserWindow;
  origin: string;
  /** It shows another computer's MINION. */
  isRemote: boolean;
}

/** The top frame of exactly these contents. A frame inside a page is somebody else. */
export const isTopOf = (event: IpcMainEvent | IpcMainInvokeEvent, contents: WebContents): boolean =>
  event.sender === contents && event.senderFrame !== null && event.senderFrame.parent === null;

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** The window with MINION, if the sender is the page it shows. */
export const askingPage = (event: IpcMainEvent | IpcMainInvokeEvent, found: Minion | null): Minion | null => {
  if (!found || !isTopOf(event, found.window.webContents)) return null;
  return originOf(event.senderFrame!.url) === found.origin ? found : null;
};
