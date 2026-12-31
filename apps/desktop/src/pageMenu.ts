import type { DesktopAction, DesktopMenuState } from '@orc/contracts';
import type { BrowserWindow, IpcMain } from 'electron';
import { askingPage, type Minion } from './senders.ts';
import { texts } from './texts.ts';
import type { Updates } from './updates.ts';

/** Chromium's zoom levels: one step is what the zoom keys do, and at both ends the menu can still be read. */
const ZOOM_STEP = 0.5;
const MAX_ZOOM_LEVEL = 3;

export interface Question {
  message: string;
  detail: string;
  button: string;
}

export interface PageMenuParts {
  ipcMain: Pick<IpcMain, 'handle'>;
  /** Null while there is no page of MINION to work with. */
  minion(): Minion | null;
  connect(): void;
  useThisComputer(): void;
  /** Opens this computer's MINION in the browser, signed in. */
  openInBrowser(): void;
  /** Null where the app can't set itself to start at sign-in. */
  startsAtSignIn(): boolean | null;
  setStartsAtSignIn(on: boolean): void;
  /** Null where the app can't look for a new version. */
  updates: Pick<Updates, 'state' | 'check' | 'act'> | null;
  quit(): void;
  /** Whether the owner said yes, in a dialog of the app that the page can't answer. */
  ask(window: BrowserWindow, question: Question): Promise<boolean>;
}

/**
 * The app's menu, which the page draws. The page of another computer is somebody else's code, so
 * each action is decided for it: it either only does what the owner can undo or must answer, or it
 * asks first, or it is refused.
 */
export const createPageMenu = ({ ipcMain, minion, connect, useThisComputer, openInBrowser, startsAtSignIn, setStartsAtSignIn, updates, quit, ask }: PageMenuParts): void => {
  let isAsking = false;

  /** One question at a time, so that a page can't pile them up. The yes counts only if the same page is still there. */
  const confirmed = async ({ window, origin }: Minion, question: Question): Promise<boolean> => {
    if (isAsking) return false;
    isAsking = true;
    try {
      if (!(await ask(window, question))) return false;
      const now = minion();
      return now?.window === window && now.origin === origin;
    } finally {
      isAsking = false;
    }
  };

  const zoom = ({ window }: Minion, level: number) =>
    window.webContents.setZoomLevel(Math.max(-MAX_ZOOM_LEVEL, Math.min(MAX_ZOOM_LEVEL, level)));

  const actions: Record<DesktopAction, (asking: Minion) => void | Promise<void>> = {
    // Only opens the app's own window, where the owner decides.
    connect: () => connect(),
    // Starts agents on this computer, which spend the owner's usage.
    useThisComputer: async asking => {
      if (!asking.isRemote) return;
      if (await confirmed(asking, { message: texts.useThisQuestion, detail: texts.useThisDetail, button: texts.useThisComputer })) useThisComputer();
    },
    // A setting of this computer, which another computer's page has no business with. The tray has it.
    startAtSignIn: asking => {
      const isOn = startsAtSignIn();
      if (!asking.isRemote && isOn !== null) setStartsAtSignIn(!isOn);
    },
    // Another computer's page is in a browser there, not here.
    openInBrowser: asking => {
      if (!asking.isRemote) openInBrowser();
    },
    // Ends in a message in the page or of the app, one at a time.
    checkForUpdate: () => updates?.check(),
    // The own page only passes on the press of a button. Another computer's page could make that up.
    update: async asking => {
      if (!updates || updates.state().step === 'none') return;
      if (asking.isRemote && !(await confirmed(asking, { message: texts.updateQuestion, detail: texts.updateDetail, button: texts.updateNow }))) return;
      await updates.act();
    },
    reload: asking => asking.window.webContents.reload(),
    zoomIn: asking => zoom(asking, asking.window.webContents.getZoomLevel() + ZOOM_STEP),
    zoomOut: asking => zoom(asking, asking.window.webContents.getZoomLevel() - ZOOM_STEP),
    zoomReset: asking => zoom(asking, 0),
    quit: async asking => {
      if (asking.isRemote && !(await confirmed(asking, { message: texts.quitQuestion, detail: texts.quitDetail, button: texts.quit }))) return;
      quit();
    },
  };

  const isAction = (value: unknown): value is DesktopAction => typeof value === 'string' && Object.hasOwn(actions, value);

  ipcMain.handle('page:menu', (event): DesktopMenuState | null => {
    const asking = askingPage(event, minion());
    return asking && { isRemote: asking.isRemote, startsAtSignIn: asking.isRemote ? null : startsAtSignIn(), update: updates?.state() ?? null };
  });

  ipcMain.handle('page:act', async (event, action: unknown) => {
    const asking = askingPage(event, minion());
    if (asking && isAction(action)) await actions[action](asking);
  });
};
