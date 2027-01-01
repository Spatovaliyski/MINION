import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCommandCheck } from '@orc/core';
import type { CheckCommand } from '@orc/contracts';
import type { Core } from '../core.ts';

/** Where a path leads, with links followed as far as it exists. */
const realPath = (given: string): string => {
  // Only to look at a folder on another computer can take very long.
  if (/^[\\/]{2}/.test(given)) return given;
  for (let known = path.resolve(given); ; known = path.dirname(known)) {
    try {
      return path.join(realpathSync.native(known), path.relative(known, given));
    } catch {
      // Not there, or not for us to see. What is above it still tells whose it is.
      if (known === path.dirname(known)) return given;
    }
  }
};

/** The check of every command, with what it has to know of this computer. */
export const createDangerCheck = ({ platform, dataDir }: Pick<Core, 'platform' | 'dataDir'>, home = os.homedir(), userTempDir = os.tmpdir()): CheckCommand => {
  const env = Object.fromEntries(Object.entries(platform.minimalEnv()).map(([name, value]) => [name.toUpperCase(), value]));
  return createCommandCheck({
    isWindows: path.sep === '\\',
    home,
    userTempDir,
    // By their usual names too: this may be a demo, or an app with a folder of its own.
    privateDirs: [dataDir, platform.dataDir(), ...['.minion', '.claude', '.codex'].map(name => path.join(home, name))],
    env,
    realPath,
    exists: place => /^[\\/]{2}/.test(place) || existsSync(place),
  });
};
