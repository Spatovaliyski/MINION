import { KEEP_TOOL_OUTPUT_MS } from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';

const EVERY_MS = 10 * 60_000;
/** Pages that were closed for less than this can continue from the log instead of loading everything again. */
const KEEP_TEXT_PIECES_MS = 24 * 3_600_000;

/**
 * Deletes the live pieces of finished texts, which are most of the log. Often, because one call
 * blocks the daemon for as long as there is something to delete. Also forgets what commands printed, and the
 * old copies of pictures that agents looked at, and removes the files of pictures that nothing has any more,
 * such as of the messages to a deleted role. Notes that nobody needs any more retire.
 * Returns the function that stops it.
 */
export const startUpkeep = ({ store, clock, log }: Core, sweepPictures: () => void, tidyNotes: () => void): (() => void) => {
  const timer = setInterval(() => {
    try {
      store.tx(w => {
        w.pruneTextPieces(clock() - KEEP_TEXT_PIECES_MS);
        w.pruneToolOutputs(clock() - KEEP_TOOL_OUTPUT_MS);
      });
      sweepPictures();
      tidyNotes();
    } catch (error) {
      log('error', 'Cleaning up failed', describeError(error));
    }
  }, EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
};
