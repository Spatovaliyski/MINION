import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { OrcError, type CommandResult, type Managed, type Platform } from '@orc/contracts';
import { folderKey, sameFolder } from './paths.ts';
import { configEnv, FIXED_CONFIG, FIXED_ENV, neutralize, parseConfig, type ConfigEntry, type ScopedEntry } from './safety.ts';

const MB = 1024 * 1024;
export const MAX_OUTPUT_BYTES = 64 * MB;
const READ_TIMEOUT_MS = 60_000;
/** Writing a whole working tree may include downloads by git-lfs. */
export const WRITE_TIMEOUT_MS = 15 * 60_000;
const LOCK_WAIT_MS = 5_000;

export interface RunOptions {
  /** On top of the fixed ones. */
  config?: readonly ConfigEntry[];
  env?: Record<string, string>;
  input?: string;
  timeoutMs?: number;
  /** Exit codes that are an answer and not a failure. */
  allow?: readonly number[] | 'any';
  /** Otherwise incomplete output is an error. */
  mayTruncate?: boolean;
}

export type RunResult = CommandResult & { code: number };
export type Run = (args: readonly string[], options?: RunOptions) => Promise<RunResult>;

export interface Session {
  /** The working tree, as Git writes it. */
  root: string;
  /** The same for all worktrees of a repository. */
  repoKey: string;
  /** False for the folder that contains the repository itself, which is the owner's. */
  linked: boolean;
  run: Run;
}

export interface SafeSession extends Session {
  config: ScopedEntry[];
  /** For a command that `start` runs in the same place. `run` has them already. */
  overrides: ConfigEntry[];
}

export interface RunnerOptions {
  platform: Pick<Platform, 'exec' | 'findProgram' | 'minimalEnv' | 'spawn'>;
  gitPath?: () => string | null;
  identity: { name: string; email: string };
}

const reasonIn = (stderr: string): string => {
  const lines = stderr.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '');
  const line = lines.findLast(text => /^(fatal|error):/.test(text)) ?? lines.at(-1) ?? 'no reason given';
  return line.replace(/^(fatal|error): */, '').slice(0, 500);
};

export const failure = (doing: string, result: CommandResult): OrcError =>
  new OrcError('internal', `Git could not ${doing}: ${reasonIn(result.stderr)}`, { exitCode: result.code });

export const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const createRunner = ({ platform, gitPath, identity }: RunnerOptions) => {
  let program: { override: string | null; path: string } | null = null;

  const findGit = async (): Promise<string> => {
    const override = gitPath?.() ?? null;
    if (program?.override === override) return program.path;
    const found = await platform.findProgram('git', override);
    if (!found) throw new OrcError('unavailable', override === null ? 'Git is not installed' : `This is not a working Git: ${override}`);
    program = { override, path: found.path };
    return found.path;
  };

  const envFor = ({ config = [], env }: Pick<RunOptions, 'config' | 'env'>, signIn = false): Record<string, string> =>
    platform.minimalEnv(
      {
        ...FIXED_ENV,
        GIT_AUTHOR_NAME: identity.name,
        GIT_AUTHOR_EMAIL: identity.email,
        GIT_COMMITTER_NAME: identity.name,
        GIT_COMMITTER_EMAIL: identity.email,
        ...configEnv([...FIXED_CONFIG, ...config]),
        ...env,
      },
      { signIn },
    );

  /**
   * For a command that takes as long as it takes and reports while it runs, on behalf of the owner,
   * who signs in with it. The caller ends it. Recorded, so that it doesn't outlive a crash.
   */
  const start = async (cwd: string, args: string[], env: Record<string, string>, config: readonly ConfigEntry[] = []): Promise<Managed> =>
    platform.spawn(await findGit(), args, { cwd, env: envFor({ env, config }, true), owner: { kind: 'setup' } });

  const once = async (cwd: string, args: readonly string[], options: RunOptions): Promise<RunResult> => {
    const exe = await findGit();
    const result = await platform.exec(exe, [...args], {
      cwd,
      env: envFor(options),
      timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS,
      maxBytes: MAX_OUTPUT_BYTES,
      ...(options.input === undefined ? {} : { input: options.input }),
    });
    if (result.timedOut) throw new OrcError('unavailable', `Git took too long: git ${args[0]}`);
    if (result.code === null) {
      // It may have been moved or updated.
      program = null;
      throw new OrcError('unavailable', `Git could not run: ${result.error ?? `ended by ${result.signal ?? 'the system'}`}`);
    }
    if (result.truncated && !options.mayTruncate) throw new OrcError('unavailable', `Git returned too much output: git ${args[0]}`);
    return { ...result, code: result.code };
  };

  const run = async (cwd: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> => {
    const giveUp = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const result = await once(cwd, args, options);
      if (result.code === 0) return result;
      // Git takes its locks before it changes anything, so a repeat is safe.
      const lock = /Unable to create '(.+\.lock)': File exists/.exec(result.stderr)?.[1];
      if (lock !== undefined) {
        if (Date.now() < giveUp) {
          await sleep(150);
          continue;
        }
        throw new OrcError('busy', `Another Git command is using this repository. If none is running, delete ${lock}`, { lock });
      }
      const { allow = [] } = options;
      if (allow === 'any' || allow.includes(result.code)) return result;
      throw failure(`run "git ${args[0]}"`, result);
    }
  };

  /**
   * `cwd` must be the top folder of a working tree. Otherwise a worktree without its .git file
   * would lead to whatever repository surrounds it, for example the owner's home folder.
   */
  const openWith = async (cwd: string, revs: readonly string[]): Promise<{ session: Session; shas: string[] }> => {
    if ((await folderKey(cwd)) === null) throw new OrcError('not_found', `This folder does not exist: ${cwd}`);
    const result = await run(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--absolute-git-dir', ...revs], { allow: 'any' });
    if (result.code !== 0) throw new OrcError('not_found', `This is not a usable Git working tree: ${cwd} (${reasonIn(result.stderr)})`);
    const [root, commonDir, gitDir, ...shas] = result.stdout.trimEnd().split(/\r?\n/);
    const repoKey = commonDir === undefined ? null : await folderKey(commonDir);
    if (!root || !gitDir || !commonDir || repoKey === null || shas.length !== revs.length || !(await sameFolder(root, cwd))) {
      throw new OrcError('not_found', `This is not the top folder of a Git working tree: ${cwd}`);
    }
    const linked = !(await sameFolder(path.resolve(commonDir), path.resolve(gitDir)));
    return { session: { root, repoKey, linked, run: (args, options) => run(cwd, args, options) }, shas };
  };
  const open = async (cwd: string): Promise<Session> => (await openWith(cwd, [])).session;

  /**
   * The commit at `ref`, with the same check of the folder as `open` but in one program instead of
   * two, because starting one is what takes the time on Windows. Null when it can't say, also for
   * a reason that `open` explains better.
   */
  const commitAt = async (cwd: string, ref: string): Promise<string | null> => {
    try {
      const sha = (await openWith(cwd, [`${ref}^{commit}`])).shas[0] ?? '';
      // Git answers with the text itself when there is a file of that name instead of a ref.
      return SHA.test(sha) ? sha : null;
    } catch (error) {
      if (error instanceof OrcError && error.code === 'not_found') return null;
      throw error;
    }
  };

  /**
   * For every command that writes, or that reads files of a working tree: those can start hooks
   * and filters. Reads the configuration each time, because an agent's shell may have changed it.
   */
  const makeSafe = async (session: Session): Promise<SafeSession> => {
    const config = parseConfig((await session.run(['config', '--list', '--show-scope', '--null'])).stdout);
    const overrides = neutralize(config);
    return {
      ...session,
      config,
      overrides,
      run: (args, options = {}) => session.run(args, { ...options, config: [...overrides, ...(options.config ?? [])] }),
    };
  };

  return { run, start, open, commitAt, makeSafe, openSafely: async (cwd: string) => makeSafe(await open(cwd)) };
};
export type Runner = ReturnType<typeof createRunner>;
