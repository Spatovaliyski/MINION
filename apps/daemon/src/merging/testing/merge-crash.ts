/**
 * Checks and merges what the data folder has waiting, run directly by Node. It ends itself, without any
 * clean-up, after one step: a Git command or a stored transaction. Between two of them nothing happens
 * that lasts. Arguments: folder of the bench, and the step: its number, its name, or
 * `name#2` for the second one of that name.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Platform, Store, StoredEvent } from '@orc/contracts';
import { testPlatform } from '../../testing/bench.ts';
import { openMerging } from './merge-bench.ts';

const [, , dir, moment] = process.argv as [string, string, string, string];
let count = 0;
const seen = new Map<string, number>();
const done = (name: string): void => {
  count++;
  appendFileSync(path.join(dir, 'steps.txt'), `${count} ${name}\n`);
  const times = (seen.get(name) ?? 0) + 1;
  seen.set(name, times);
  if (moment !== String(count) && moment !== (times === 1 ? name : `${name}#${times}`)) return;
  // For the test: it was this and not a fault that ended the process.
  writeFileSync(path.join(dir, 'crashed'), moment);
  process.kill(process.pid, 'SIGKILL');
};

const real = testPlatform(path.join(dir, 'data'));
const platform: Platform = {
  ...real,
  exec: async (file, args, options) => {
    const result = await real.exec(file, args, options);
    const command = args.findIndex(arg => /^(add|checkout|clean|commit|commit-tree|merge|read-tree|reset|update-ref|worktree)$/.test(arg));
    done(command < 0 ? 'git reads' : `git ${args.slice(command, command + (args[command] === 'worktree' || args[command + 1] === '--abort' ? 2 : 1)).join(' ')}`);
    return result;
  },
};
const nameOf = ({ type, payload }: StoredEvent): string => {
  if (type === 'task.state') return payload.cause;
  return type === 'gate.started' || type === 'gate.finished' ? `${payload.run.phase} ${type} ${payload.run.gate}` : type;
};
const wrapStore = (store: Store): Store => ({
  ...store,
  tx: change => {
    const from = store.read.latestSeq();
    const result = store.tx(change);
    done(`tx ${store.read.events(from, 50).map(nameOf).join(', ')}`);
    return result;
  },
});

const run = openMerging(dir, { platform, wrapStore });
await run.start();
// For the last steps: whoever asks for a number that doesn't exist wants to know that.
const settled = setInterval(() => {
  const busy = run.store.read.tasks({ states: ['verifying', 'merging'] }).length > 0 || run.store.read.tasks({ states: ['merged', 'closed'] }).some(task => task.worktree !== null);
  if (busy) return;
  clearInterval(settled);
  setTimeout(() => void run.stop().then(() => process.exit(0)), 1500);
}, 100);
