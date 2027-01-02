import type { WorkingNow } from '@orc/contracts';
import type { MessageBoxOptions } from 'electron';
import { texts } from './texts.ts';

interface Shown {
  once(event: 'closed', listener: () => void): unknown;
  removeListener(event: 'closed', listener: () => void): unknown;
}

export interface QuitQuestionParts<W extends Shown> {
  showMessageBox(parent: W, options: MessageBoxOptions): Promise<{ response: number }>;
  /** The open window that has something to look at, also when it is hidden. Null without one. */
  current(): W | null;
  bringUp(window: W): void;
  /** A window only for this question. */
  open(): W;
  close(window: W): void;
}

/**
 * Asks whether to quit while work runs. Always in a window: on a Mac a question without one can't be taken off the screen, so it would hold
 * up a shutdown, and the whole app stands still behind it.
 */
export const createQuitQuestion =
  <W extends Shown>({ showMessageBox, current, bringUp, open, close }: QuitQuestionParts<W>) =>
  async (now: WorkingNow | null, signal: AbortSignal): Promise<boolean> => {
    const existing = current();
    const parent = existing ?? open();
    const { promise: gone, resolve } = Promise.withResolvers<{ response: null }>();
    // The question goes with its window, and nobody has said yes.
    const onClosed = () => resolve({ response: null });
    parent.once('closed', onClosed);
    try {
      // The question of a hidden window can't be seen.
      bringUp(parent);
      const question = showMessageBox(parent, {
        type: 'question',
        message: texts.quitWorkQuestion,
        detail: texts.quitWorkDetail(now),
        buttons: [texts.quit, texts.cancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal,
      });
      return (await Promise.race([question, gone])).response === 0;
    } finally {
      parent.removeListener('closed', onClosed);
      if (!existing) close(parent);
    }
  };
