import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/** Lives a minute at most, so a failed test leaves nothing behind for long. */
const SLEEPER = 'setTimeout(() => {}, 60_000)';

/**
 * Node programs that print one JSON line with the pids they know, as [root, child, grandchild].
 * `detached` is needed because Node ends its other children together with itself on Windows.
 */
export const SCRIPTS = {
  /** All three keep running. */
  tree: `
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(`
      const { spawn } = require('child_process');
      const grandchild = spawn(process.execPath, ['-e', ${JSON.stringify(SLEEPER)}], { stdio: 'ignore' });
      console.log(grandchild.pid);
      ${SLEEPER};
    `)}], { stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout.once('data', pid => console.log(JSON.stringify([process.pid, child.pid, Number(pid)])));
    ${SLEEPER};
  `,
  /** The child ends at once, so that nothing links the grandchild to the root any more. */
  brokenChain: `
    const { spawnSync } = require('child_process');
    const child = spawnSync(process.execPath, ['-e', ${JSON.stringify(`
      const { spawn } = require('child_process');
      const grandchild = spawn(process.execPath, ['-e', ${JSON.stringify(SLEEPER)}], { stdio: 'ignore', detached: true, windowsHide: true });
      grandchild.unref();
      console.log(grandchild.pid);
    `)}], { encoding: 'utf8' });
    console.log(JSON.stringify([process.pid, child.pid, Number(child.stdout)]));
    if (!process.argv.includes('exit')) ${SLEEPER};
  `,
  /** The child inherits the output pipes and outlives the root. */
  holdsPipe: `
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(SLEEPER)}], { stdio: 'inherit', detached: true, windowsHide: true });
    child.unref();
    console.log(JSON.stringify([process.pid, child.pid]));
  `,
};

export const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const waitUntil = async (condition: () => boolean, ms = 5_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) return false;
    await sleep(25);
  }
  return true;
};

/** For cleaning up after a failed test. The pids come from our own scripts. */
export const forceKill = (pids: Iterable<number>) => {
  for (const pid of pids) {
    if (!isRunning(pid)) continue;
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  }
};
