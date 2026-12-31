import type { DesktopNotice } from '@orc/contracts';
import type { IpcMain, Notification as ElectronNotification } from 'electron';
import { askingPage, type Minion } from './senders.ts';

/** A system cuts off what is longer, and the page of another computer is somebody else's code. */
const MAX_TITLE = 100;
const MAX_BODY = 200;
/** What Windows takes of a tag. The end of ours tells them apart. */
const MAX_TAG = 64;
/** Electron drops the press of a notification it no longer holds. More than these lie unread only after days away. */
const KEPT = 30;
/** A system that neither shows it nor says why not. */
const NO_ANSWER_MS = 3000;

export interface NoticeParts {
  ipcMain: Pick<IpcMain, 'handle'>;
  Notification: typeof ElectronNotification;
  /** Null while there is no page of MINION to work with. */
  minion(): Minion | null;
  /** Brings up the window, also from the tray. */
  show(): void;
}

/** Inside the app and nowhere else: not another site, however it is written. */
const isAppAddress = (to: string): boolean => /^\/(?![/\\])/.test(to);

const isNotice = (value: unknown): value is DesktopNotice => {
  const { title, body, tag, to } = (value ?? {}) as Partial<Record<keyof DesktopNotice, unknown>>;
  return typeof title === 'string' && typeof body === 'string' && typeof tag === 'string' && typeof to === 'string' && isAppAddress(to);
};

/** The system notifications that the page in the window asks for, also while the window is in the tray. */
export const createNotices = ({ ipcMain, Notification, minion, show }: NoticeParts): void => {
  const kept = new Map<string, ElectronNotification>();

  ipcMain.handle('page:notify', (event, notice: unknown) => {
    const asking = askingPage(event, minion());
    if (!asking || !isNotice(notice) || !Notification.isSupported()) return false;
    const { title, body, tag, to } = notice;
    const shown = new Notification({ id: tag.slice(-MAX_TAG), title: title.slice(0, MAX_TITLE), body: body.slice(0, MAX_BODY) });
    shown.on('click', () => {
      show();
      const now = minion();
      // Not for the page of another computer than the one that asked: the address means nothing there.
      if (now?.origin === asking.origin) now.window.webContents.send('page:open', to);
    });
    kept.delete(tag);
    kept.set(tag, shown);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);

    return new Promise<boolean>(resolve => {
      const answer = (isShown: boolean) => {
        clearTimeout(timer);
        resolve(isShown);
      };
      const timer = setTimeout(answer, NO_ANSWER_MS, false);
      shown.once('show', () => answer(true));
      shown.once('failed', () => answer(false));
      shown.show();
    });
  });
};
