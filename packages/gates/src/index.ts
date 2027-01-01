import type { DiffFile, GateDef, GatesPort, Platform, ProjectConfig, ReviewFlag } from '@orc/contracts';
import { parseConfig } from './config.ts';
import { findFlags } from './flags.ts';
import { createMachineLock, defaultLockPath } from './lock.ts';
import { DEFAULT_MAX_LOG_BYTES } from './output.ts';
import { createRunner, type CommandOptions, type GateOptions, type GateResult } from './run.ts';

export { TAIL_LINES } from './output.ts';
export type { CommandOptions, GateOptions, GateResult } from './run.ts';
export { judgeGate, runGateChecked, type WorktreeSnapshot } from './worktree.ts';

export interface GatesOptions {
  platform: Platform;
  /** One file for the whole computer, so that two daemons don't run exclusive gates at once. */
  lockPath?: string;
  /** Past this, the log keeps only the last lines in addition. */
  maxLogBytes?: number;
}

export interface Gates extends GatesPort {
  run(gate: GateDef, options: GateOptions): Promise<GateResult>;
  /**
   * `manifests`: the text of each package.json by its path, as the base branch has it. With them,
   * a file that a gate starts through a script such as `pnpm test` is flagged as well.
   */
  flags(files: DiffFile[], patch: string, config: ProjectConfig, manifests?: ReadonlyMap<string, string>): ReviewFlag[];
}

export const createGates = ({ platform, lockPath = defaultLockPath(), maxLogBytes = DEFAULT_MAX_LOG_BYTES }: GatesOptions): Gates => {
  const runCommand = createRunner({ platform, maxLogBytes });
  const lock = createMachineLock(lockPath);
  return {
    parseConfig,
    run: ({ run, timeoutSec, exclusive }, { gateRunId, ...options }) =>
      runCommand({ name: 'gate', run, timeoutSec, lock: exclusive ? lock : null, owner: { kind: 'gate', gateRunId } }, options),
    flags: findFlags,
  };
};

/**
 * Prepares a new worktree with the project's `setup` command, under the same rules as a gate.
 * The runner answers null when the project has none.
 */
export const createSetup = ({ platform, maxLogBytes = DEFAULT_MAX_LOG_BYTES }: Omit<GatesOptions, 'lockPath'>) => {
  const runCommand = createRunner({ platform, maxLogBytes });
  return async ({ setup, setupTimeoutSec }: Pick<ProjectConfig, 'setup' | 'setupTimeoutSec'>, options: CommandOptions): Promise<GateResult | null> =>
    setup === null ? null : runCommand({ name: 'setup', run: setup, timeoutSec: setupTimeoutSec, lock: null, owner: { kind: 'setup' } }, options);
};
