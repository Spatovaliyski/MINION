import { writeFileSync } from 'node:fs';
import { createSetup, runGateChecked, type GateResult, type WorktreeSnapshot } from '@orc/gates';
import { worktreeEnv, type Git } from '@orc/git';
import { OrcError, type GateDef, type Platform, type ProjectConfig } from '@orc/contracts';

/**
 * What comes before the gates is stored as a run as well: it can take as long as they do, needs a slot
 * and has a log. No gate can have this name, because theirs contain no spaces.
 */
export const PREPARATION = 'checkout and setup';

/** What Git says of a folder in which gates run, before and after each of them. */
export const snapshotOf = (git: Pick<Git, 'head' | 'status'>, dir: string) => async (): Promise<WorktreeSnapshot> => ({ head: await git.head(dir), dirty: (await git.status(dir)).dirty });

/** Runs the project's setup in a fresh checkout. The folder must be exactly the commit afterwards. */
export const createPreparation = ({ platform, git }: { platform: Platform; git: Pick<Git, 'head' | 'status'> }) => {
  const setup = createSetup({ platform });
  return async (config: ProjectConfig, { dir, ...run }: { dir: string; gateRunId: string; logPath: string; signal: AbortSignal }): Promise<GateResult> => {
    const { logPath, signal } = run;
    const runSetup = async (): Promise<GateResult> => {
      const result = await setup(config, { cwd: dir, env: { ...worktreeEnv }, logPath, signal });
      if (result) return result;
      writeFileSync(logPath, '[This project has no setup command]\n');
      return { status: 'passed', exitCode: 0, tail: '' };
    };
    const gate: GateDef = { name: PREPARATION, run: config.setup ?? '', timeoutSec: config.setupTimeoutSec, exclusive: false, beforeReview: true };
    try {
      return await runGateChecked({ run: runSetup }, gate, { ...run, cwd: dir, env: {} }, snapshotOf(git, dir));
    } catch (error) {
      // Its files differ from the commit before anything has run, for example through .gitattributes.
      if (!(error instanceof OrcError) || error.code !== 'conflict') throw error;
      writeFileSync(logPath, `[${error.message}]\n`);
      return { status: 'failed', exitCode: null, tail: error.message };
    }
  };
};
