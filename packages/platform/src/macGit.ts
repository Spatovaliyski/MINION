import { setTimeout as sleep } from 'node:timers/promises';
import type { Platform } from '@orc/contracts';

const LOOK_EVERY_MS = 3_000;
const START_TIMEOUT_MS = 30_000;
/** Apple's window needs a moment to come up, and Git another one after the window is gone. */
const LOOKS_WITHOUT_WINDOW = 10;
/** The program behind Apple's window. It ends when its work is done, and when the owner closes it. */
const APPLE_INSTALLER = 'Install Command Line Developer Tools';

export interface AppleGitDeps {
  exec: Platform['exec'];
  minimalEnv: Platform['minimalEnv'];
  findProgram: Platform['findProgram'];
  signal: AbortSignal;
  lookEveryMs?: number;
}

/**
 * Asks macOS for Git, which opens a window of Apple: the owner agrees there, and the system does the
 * rest. All that can be done from here is to wait until Git answers. Stopping only ends the waiting.
 */
export const installAppleGit = async ({ exec, minimalEnv, findProgram, signal, lookEveryMs = LOOK_EVERY_MS }: AppleGitDeps): Promise<void> => {
  const run = (exe: string, args: string[]) => exec(exe, args, { cwd: '/', env: minimalEnv(), timeoutMs: START_TIMEOUT_MS, signal });

  const { code, stderr, error } = await run('/usr/bin/xcode-select', ['--install']);
  signal.throwIfAborted();
  // It also ends like this when the tools are there already, and then Git has to answer.
  if (code !== 0 && !(await findProgram('git'))) throw new Error(`macOS did not start to install Git: ${error ?? stderr.slice(0, 300)}`);

  for (let looksLeft = LOOKS_WITHOUT_WINDOW; ; looksLeft--) {
    if (await findProgram('git')) return;
    if (looksLeft === 0) throw new Error("Apple's window was closed before Git was there");
    await sleep(lookEveryMs, undefined, { signal });
    if ((await run('/usr/bin/pgrep', ['-f', APPLE_INSTALLER])).code === 0) looksLeft = LOOKS_WITHOUT_WINDOW;
  }
};
