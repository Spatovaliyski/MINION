import { execFile } from 'node:child_process';

const MARK = '__MINION_PATH__';
const TIMEOUT_MS = 10_000;

/**
 * Prints the PATH between two marks. The marks are quoted apart from it: written as one string,
 * the shell would read `$PATH__MINION_PATH__` as the name of another variable.
 */
export const PATH_COMMAND = `printf '%s' '${MARK}'"$PATH"'${MARK}'`;

/** What the shell printed between the marks. Its startup files may print anything around them. */
export const pathIn = (output: string): string | null => {
  const [, path] = output.split(MARK);
  return path?.trim() ? path.trim() : null;
};

/**
 * The PATH of the user's shell. An app opened from the Finder gets a very short one, without
 * the places where Git, Claude Code or Codex are usually installed. Null when the shell can't say.
 */
export const shellPath = (shell: string): Promise<string | null> =>
  new Promise(resolve => {
    // An interactive shell ignores a polite request to end, and may wait for input.
    const child = execFile(shell, ['-ilc', PATH_COMMAND], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL' }, (error, stdout) => resolve(error ? null : pathIn(stdout)));
    child.stdin?.end();
  });
