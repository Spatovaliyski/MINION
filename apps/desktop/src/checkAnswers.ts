import type { DesktopCheck } from '@orc/contracts';
import type { BrowserWindow, IpcMain } from 'electron';
import { askingPage, type Minion } from './senders.ts';
import type { CheckResult } from './updates.ts';

export interface CheckAnswerParts {
  ipcMain: Pick<IpcMain, 'on'>;
  /** Null while there is no page of MINION to work with. */
  minion(): Minion | null;
  bringUp(window: BrowserWindow): void;
  /** Shows it in a dialog of the system. */
  showDialog(result: CheckResult): void;
}

const forPage = (result: CheckResult): DesktopCheck => ('version' in result ? { found: result.found, version: result.version } : { found: result.found });

/**
 * Answers a check for a new version in the page, which looks like the rest of the app. A dialog of
 * the system is left for when no page can show it: none is open, or it is an older one.
 */
export const createCheckAnswers = ({ ipcMain, minion, bringUp, showDialog }: CheckAnswerParts): ((result: CheckResult) => void) => {
  /** Sent to the page, which has not said that nobody there shows it. */
  let sent: CheckResult | null = null;

  ipcMain.on('page:check-unheard', event => {
    if (!sent || !askingPage(event, minion())) return;
    const result = sent;
    sent = null;
    showDialog(result);
  });

  return result => {
    const page = minion();
    if (!page) return showDialog(result);
    sent = result;
    // The check can come from the tray, with the window hidden or behind others.
    bringUp(page.window);
    page.window.webContents.send('page:check', forPage(result));
  };
};
