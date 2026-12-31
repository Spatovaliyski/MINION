import { renameSync, writeFileSync } from 'node:fs';

const TRIES = 50;

/**
 * Replaces the file in one step. The stand-in and the test read it while the other writes it, and
 * would find it empty for a moment if it were written in place.
 */
export const writeState = (file: string, state: unknown): void => {
  const next = `${file}.${process.pid}`;
  writeFileSync(next, JSON.stringify(state));
  for (let tries = 1; ; tries++) {
    try {
      return renameSync(next, file);
    } catch (error) {
      // Windows refuses while somebody has the old file open, which a reader has only for a moment.
      if (tries === TRIES || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
};
