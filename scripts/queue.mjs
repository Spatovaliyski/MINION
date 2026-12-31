// Lets only one large test run at a time work on this PC, whichever worktree or session starts it.
// Several at once slow each other down until tests fail on their time limits.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const POLL_MS = 1000;
const SAY_AGAIN_MS = 60_000;
const BUSY = 5;

process.removeAllListeners('warning');
const { DatabaseSync } = await import('node:sqlite');

const minutes = ms => `${Math.max(1, Math.round(ms / 60_000))} min`;

/**
 * Resolves once no other run is going. The turn ends with this process, however that ends: the
 * lock belongs to an open file, so a crash can't leave it behind.
 */
export const waitForTurn = async what => {
  // All worktrees share this folder, and Git never lists what is in it.
  const folder = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
  const holder = path.join(folder, 'minion-tests.json');
  const lock = new DatabaseSync(path.join(folder, 'minion-tests.lock'), { timeout: 0 });
  const from = Date.now();
  let said = 0;
  for (;;) {
    try {
      lock.exec('BEGIN EXCLUSIVE');
      break;
    } catch (error) {
      if (error.errcode !== BUSY) throw error;
    }
    if (Date.now() - said >= SAY_AGAIN_MS) {
      said = Date.now();
      let who = 'another run';
      try {
        const { what, where, since } = JSON.parse(readFileSync(holder, 'utf8'));
        who = `${what} in ${where}, for ${minutes(Date.now() - since)} now`;
      } catch {
        // It has only just begun, and the name is a courtesy.
      }
      console.log(`Waiting for its turn (${who})`);
    }
    // Not all at the same moment, so that nobody always loses.
    await sleep(POLL_MS + Math.random() * POLL_MS);
  }
  writeFileSync(holder, JSON.stringify({ what, where: path.basename(path.resolve(import.meta.dirname, '..')), since: Date.now() }));
  if (said > 0) console.log(`Waited ${minutes(Date.now() - from)}, starting now`);
  // Held from here on, or the garbage collector would close the file.
  globalThis.testTurn = lock;
};
