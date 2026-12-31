import { statSync } from 'node:fs';
import path from 'node:path';
import { OrcError, type AddProjectProblem, type ErrorCode } from '@orc/contracts';
import type { Git } from '@orc/git';
import { repositoriesIn } from './nested.ts';
import type { ConfigReader } from './projectConfig.ts';

export interface Located {
  /** Of the repository, which can be above the folder that was given. */
  root: string;
  /** The base branch: the one that was asked for, or what the project itself says. */
  branch: string;
  config: Awaited<ReturnType<ConfigReader>>;
}

/** Finds the repository of a folder the owner named. Throws with an AddProjectProblem when it can't be a project. */
export type Locate = (input: { rootPath: string; baseBranch?: string | undefined }) => Promise<Located>;

export const refusal = (code: ErrorCode, reason: AddProjectProblem['reason'], message: string, repositories: string[] = []): OrcError =>
  new OrcError(code, message, { reason, repositories } satisfies AddProjectProblem);

export const createLocate = (git: Pick<Git, 'inspect'>, readConfig: ConfigReader): Locate => async ({ rootPath, baseBranch }) => {
  if (!path.isAbsolute(rootPath)) throw refusal('invalid', 'not_absolute', 'Enter the full path of the folder');
  if (!statSync(rootPath, { throwIfNoEntry: false })?.isDirectory()) throw refusal('not_found', 'no_folder', 'There is no such folder');
  const found = await git.inspect(rootPath);
  if (!found) throw refusal('rule_broken', 'no_repository', 'This folder is not inside a Git repository', await repositoriesIn(rootPath));
  if (found.branches.length === 0) throw refusal('rule_broken', 'no_commit', 'This repository has no commit yet. Make a first one, then add it');
  if (baseBranch !== undefined && !found.branches.includes(baseBranch)) throw refusal('invalid', 'no_branch', `There is no branch "${baseBranch}"`);

  const start = baseBranch ?? found.currentBranch ?? found.branches.find(b => b === 'main' || b === 'master') ?? (found.branches[0] as string);
  let branch = found.branches.includes(start) ? start : (found.branches[0] as string);
  let config = await readConfig({ rootPath: found.root, baseBranch: branch });
  // After it has been read, the file decides. It has to agree with itself on the branch it names.
  const named = config.config?.baseBranch;
  if (baseBranch === undefined && named !== undefined && named !== branch && found.branches.includes(named)) {
    branch = named;
    config = await readConfig({ rootPath: found.root, baseBranch: branch });
  }
  return { root: found.root, branch, config };
};
