import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCommandCheck, createHarmlessCheck, type Surroundings } from '@orc/core';
import type { CheckCommand, ProviderDeps } from '@orc/contracts';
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

/** What the checks of commands have to know of this computer. */
const surroundings = ({ platform, dataDir }: Pick<Core, 'platform' | 'dataDir'>, home = os.homedir(), userTempDir = os.tmpdir()): Surroundings => {
  const env = Object.fromEntries(Object.entries(platform.minimalEnv()).map(([name, value]) => [name.toUpperCase(), value]));
  return {
    isWindows: path.sep === '\\',
    home,
    userTempDir,
    // By their usual names too: this may be a demo, or an app with a folder of its own.
    privateDirs: [dataDir, platform.dataDir(), ...['.minion', '.claude', '.codex'].map(name => path.join(home, name))],
    env,
    realPath,
    exists: place => /^[\\/]{2}/.test(place) || existsSync(place),
  };
};

export const createDangerCheck = (...of: Parameters<typeof surroundings>): CheckCommand => createCommandCheck(surroundings(...of));

/** What every adapter asks about a command. */
export const createCommandChecks = (...of: Parameters<typeof surroundings>): Pick<ProviderDeps, 'checkCommand' | 'isHarmless'> => {
  const world = surroundings(...of);
  return { checkCommand: createCommandCheck(world), isHarmless: createHarmlessCheck(world) };
};
