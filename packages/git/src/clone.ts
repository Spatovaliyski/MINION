import path from 'node:path';
import type { ClonePhase, CloneProblem, Platform } from '@orc/contracts';
import type { Runner } from './runner.ts';

export interface CloneOptions {
  /** Aborting ends Git and everything it started. The caller deletes the folder. */
  signal: AbortSignal;
  onProgress(phase: ClonePhase, percent: number): void;
}

export type CloneResult = { ok: true } | ({ ok: false } & CloneProblem);

const MAX_KEPT_ERRORS = 16 * 1024;
const MAX_DETAIL = 300;

const PHASES: Readonly<Record<string, ClonePhase>> = {
  'Counting objects': 'connecting',
  'Compressing objects': 'connecting',
  'Receiving objects': 'receiving',
  'Resolving deltas': 'resolving',
  'Updating files': 'checking_out',
};
const PROGRESS = new RegExp(`^(?:remote: )?(${Object.keys(PHASES).join('|')}):\\s+(\\d{1,3})%`);

export const progressIn = (line: string): { phase: ClonePhase; percent: number } | null => {
  const [, name = '', percent] = PROGRESS.exec(line) ?? [];
  const phase = PHASES[name];
  return phase ? { phase, percent: Math.min(100, Number(percent)) } : null;
};

/** The first that fits counts: SSH ends every failure with the same words about the repository. */
const REASONS: readonly (readonly [RegExp, CloneProblem['reason']])[] = [
  [/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i, 'unknown_host'],
  [/Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|Permission denied \(|Access denied|Invalid username|returned error: 40[13]|interactivity has been disabled|cannot prompt/i, 'sign_in'],
  [/Repository not found|repository '.*' not found|does not appear to be a git repository|returned error: 404|could not be found/i, 'not_found'],
  [/Could not resolve host|Failed to connect|Connection (?:refused|timed out|closed|reset)|Network is unreachable|unable to access|Could not read from remote repository|early EOF/i, 'unreachable'],
];

/** Git's own settings can put a name and token into an address it names. */
export const withoutPassword = (text: string): string => text.replace(/\/\/[^/@\s'"]*@/g, '//');

export const problemIn = (stderr: string): CloneProblem => {
  const reason = REASONS.find(([pattern]) => pattern.test(stderr))?.[1] ?? 'failed';
  if (reason !== 'failed' && reason !== 'unreachable') return { reason, detail: null };
  const lines = stderr.split(/[\r\n]+/).map(line => line.trim()).filter(line => line !== '' && !progressIn(line));
  const line = lines.findLast(text => /^(fatal|error|ssh):/.test(text)) ?? lines.at(-1);
  const detail = line && withoutPassword(line.replace(/^(fatal|error): */, '')).slice(0, MAX_DETAIL);
  return { reason, detail: detail || null };
};

/** So that SSH fails where it would ask for a password, a passphrase or whether to trust a server. */
export const withoutQuestions = (command: string): string => {
  const [, quoted, single, plain] = /^\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(command) ?? [];
  const program = (quoted ?? single ?? plain ?? '').split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.exe$/, '');
  if (program === 'ssh') return `${command} -o BatchMode=yes`;
  return program === 'plink' || program === 'tortoiseplink' ? `${command} -batch` : command;
};

/** Signs in the way the owner's own Git does without being asked. `configured`: their core.sshCommand, empty when they have none. */
export const signInEnv = (platform: Pick<Platform, 'minimalEnv'>, configured: string): Record<string, string> => {
  const own = platform.minimalEnv({}, { signIn: true });
  const ssh = own.GIT_SSH_COMMAND || configured || (own.GIT_SSH ? `"${own.GIT_SSH.replaceAll('\\', '/')}"` : 'ssh');
  // Empty, so that no window asks either.
  return { GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_SSH_COMMAND: withoutQuestions(ssh) };
};

/**
 * Clones into an empty folder. Signs in only the way the owner's own Git does without being asked:
 * a helper that has the password, or an SSH key that needs no typing. The address must have passed
 * `cloneAddressProblem`.
 */
export const clone = async (
  runner: Runner,
  platform: Pick<Platform, 'minimalEnv'>,
  address: string,
  folder: string,
  { signal, onProgress }: CloneOptions,
): Promise<CloneResult> => {
  // A repository around the folder must not have a say: its settings could name programs.
  const ceiling = { GIT_CEILING_DIRECTORIES: path.dirname(folder) };
  const configured = (await runner.run(folder, ['config', '--get', 'core.sshCommand'], { env: ceiling, allow: [1] })).stdout.trim();
  const child = await runner.start(folder, ['clone', '--progress', '--no-recurse-submodules', '--', address, '.'], {
    ...ceiling,
    // Also after the owner's settings have rewritten the address: no helper programs and no folders.
    GIT_ALLOW_PROTOCOL: 'https:http:ssh:git',
    ...signInEnv(platform, configured),
  });

  let errors = '';
  let line = '';
  child.onStdout(() => {});
  child.onStderr(chunk => {
    const text = Buffer.from(chunk).toString();
    errors = (errors + text).slice(-MAX_KEPT_ERRORS);
    const lines = (line + text).split(/[\r\n]/);
    line = lines.pop()!.slice(-200);
    const latest = lines.map(progressIn).findLast(progress => progress !== null);
    if (latest) onProgress(latest.phase, latest.percent);
  });
  child.stdin.end();
  const stop = () => void child.kill().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const exit = await child.exit;
    return exit.code === 0 && !signal.aborted ? { ok: true } : { ok: false, ...problemIn(exit.error ?? errors) };
  } finally {
    signal.removeEventListener('abort', stop);
  }
};
