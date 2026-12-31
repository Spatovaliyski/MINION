import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Platform, PushChoice, PushProblem, PushRemote, PushSetupProblem, Sha } from '@orc/contracts';
import { withoutPassword, problemIn, signInEnv } from './clone.ts';
import { SHA, type Runner, type SafeSession } from './runner.ts';

const LOOK_TIMEOUT_MS = 30_000;
/** Enough for a first push of a large history over a slow line, and an end for one that hangs. */
const PUSH_TIMEOUT_MS = 10 * 60_000;
const MAX_KEPT = 64 * 1024;
const MAX_DETAIL = 500;

/** Where a branch goes. `fromSha`: where the remote was when this computer last heard of it. */
export type PushPlace = { ok: true; remote: PushRemote; fromSha: Sha | null } | { ok: false; problem: PushSetupProblem };
export type PushResult =
  /** `already`: the remote had it, for example because the app was ended before it could note that. */
  | { ok: true; already: boolean }
  /** `detail`: what Git or the remote said, without a sign-in. It is text of others. */
  | { ok: false; problem: PushProblem; detail: string | null };

export interface PushOptions {
  /** Aborting ends Git and everything it started. */
  signal: AbortSignal;
  timeoutMs?: number;
}

const NAMES: Readonly<Record<string, string>> = { 'github.com': 'GitHub', 'ssh.github.com': 'GitHub', 'gitlab.com': 'GitLab', 'bitbucket.org': 'Bitbucket' };
const isDrive = (address: string): boolean => /^[a-z]:[\\/]/i.test(address);

/** What people may see of an address, which can have a name and a password in it. Null for a kind that MINION doesn't push to. */
export const placeOf = (address: string, remote: string): { name: string; address: string; folder: string | null } | null => {
  if (/^[^/\\:]*::/.test(address) || /[\p{Cc}]/u.test(address)) return null;
  const inFolder = (folder: string) => ({ name: remote, address: folder, folder });
  if (isDrive(address)) return inFolder(address);
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(address);
  if (url?.[1]?.toLowerCase() === 'file') return inFolder(decodeURIComponent(url[3] ?? '').replace(/^\/(?=[a-z]:)/i, ''));
  if (url && !['https', 'http', 'ssh', 'git'].includes(url[1]!.toLowerCase())) return null;
  const short = url ? null : /^(?:[^/\\]*@)?([^/\\:@]+|\[[^\]]+\]):(.*)$/.exec(address);
  if (!url && !short) return inFolder(address);
  const host = (url ? url[2]!.slice(url[2]!.lastIndexOf('@') + 1) : short![1]!).toLowerCase();
  const rest = (url ? url[3]! : short![2]!).replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (host === '') return null;
  const bare = host.replace(/:\d+$/, '');
  return { name: NAMES[bare] ?? bare, address: rest === '' ? host : `${host}/${rest}`, folder: null };
};

/**
 * A folder inside the project is refused: Git runs the hooks of the repository it pushes to, and those there
 * can come with the project.
 */
const isInside = (root: string, folder: string): boolean => {
  const real = (file: string): string => (existsSync(file) ? realpathSync.native(file) : path.resolve(file));
  const way = path.relative(real(root), real(path.resolve(root, folder)));
  return way === '' || (!path.isAbsolute(way) && way !== '..' && !way.startsWith(`..${path.sep}`));
};

interface Found {
  remote: string;
  tracking: string;
  isFolder: boolean;
  place: PushRemote;
}

const find = async (session: SafeSession, branch: string): Promise<Found | PushSetupProblem> => {
  const names = (await session.run(['remote'])).stdout.split(/\r?\n/).filter(Boolean);
  if (names.length === 0) return 'no_remote';
  const format = '%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)';
  const [tracking = '', remote = '', ref = ''] = (await session.run(['for-each-ref', `--format=${format}`, `refs/heads/${branch}`])).stdout.split(/\r?\n/)[0]!.split('\0');
  // "." is a branch that follows another one of this very repository.
  if (!names.includes(remote) || !tracking.startsWith('refs/remotes/') || !ref.startsWith('refs/heads/')) return 'no_upstream';
  // It names a program of the repository's choice.
  if (session.config.some(({ key }) => key === `remote.${remote}.vcs`)) return 'address';

  const read = async (...options: string[]) => (await session.run(['remote', 'get-url', '--all', ...options, '--', remote])).stdout.split(/\r?\n/).filter(Boolean);
  const [from, to] = [await read(), await read('--push')];
  // Git would push to each of several, and not only to the one that the branch follows.
  if (to.length !== 1 || from.length === 0) return 'address';
  const [place, looked] = [placeOf(to[0]!, remote), placeOf(from[0]!, remote)];
  if (!place || place.address !== looked?.address || (place.folder !== null && isInside(session.root, place.folder))) return 'address';
  return { remote, tracking, isFolder: place.folder !== null, place: { name: place.name, address: place.address, branch: ref.slice('refs/heads/'.length) } };
};

const shaAt = async (session: SafeSession, ref: string): Promise<Sha | null> => {
  const result = await session.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allow: [1, 128] });
  const sha = result.stdout.trim();
  return result.code === 0 && SHA.test(sha) ? sha : null;
};

export const pushPlace = async (runner: Runner, repo: string, branch: string): Promise<PushPlace> => {
  const session = await runner.openSafely(repo);
  const found = await find(session, branch);
  return typeof found === 'string' ? { ok: false, problem: found } : { ok: true, remote: found.place, fromSha: await shaAt(session, found.tracking) };
};

/** Without what would change the look of the page or the log it is shown in. */
const clean = (text: string): string | null =>
  withoutPassword(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')).replace(/[^\P{Cc}\n]/gu, '').trim().slice(0, MAX_DETAIL) || null;

/** Of `git push --porcelain`: one line starts with "!" for a branch that was not taken. */
export const pushProblemIn = (stdout: string, stderr: string): { problem: PushProblem; detail: string | null } => {
  const said = stderr.split(/[\r\n]+/).flatMap(line => /^remote: ?(.*\S)/.exec(line)?.[1] ?? []).join('\n');
  const [, kind = '', why = ''] = /^!\t[^\t]*\t\[([^\]]+)\](?: \((.*)\))?/m.exec(stdout) ?? [];
  if (kind === 'rejected') return /fetch first|non-fast-forward/.test(why) ? { problem: 'remote_ahead', detail: null } : { problem: 'refused', detail: clean(why) };
  if (kind !== '') return { problem: 'refused', detail: clean(said || why) };
  const denied = /^(?:remote: |ERROR: )(.*(?:Permission to|Write access|not allowed to push).*)$/m.exec(stderr)?.[1];
  if (denied) return { problem: 'refused', detail: clean(denied) };
  const { reason, detail } = problemIn(stderr);
  return { problem: reason === 'exists' || reason === 'folder' || reason === 'name' || reason === 'address' || reason === 'credentials' ? 'failed' : reason, detail: detail && clean(detail) };
};

/**
 * Pushes exactly the commits of `choice` to the branch that `branch` follows, or nothing. Looks at the remote first:
 * it may have them already, have others, or lack more than was shown. Never forces, and takes no tags and no other branch along.
 * Signs in only the way the owner's own Git does without being asked. The hooks of the repository stay off, as for every other command here.
 */
export const push = async (
  runner: Runner,
  platform: Pick<Platform, 'minimalEnv'>,
  repo: string,
  branch: string,
  { headSha, fromSha, remote: shown }: PushChoice,
  { signal, timeoutMs = PUSH_TIMEOUT_MS }: PushOptions,
): Promise<PushResult> => {
  const session = await runner.openSafely(repo);
  const no = (problem: PushProblem, detail: string | null = null): PushResult => ({ ok: false, problem, detail });
  const found = await find(session, branch);
  if (typeof found === 'string') return no(found);
  const { remote, tracking, isFolder, place } = found;
  if (place.address !== shown.address || place.branch !== shown.branch) return no('changed');
  const isAncestor = async (ancestor: Sha, descendant: Sha) => (await session.run(['merge-base', '--is-ancestor', ancestor, descendant], { allow: [1] })).code === 0;
  if ((await shaAt(session, headSha)) === null || !(await isAncestor(headSha, `refs/heads/${branch}`))) return no('changed');

  const configured = (await session.run(['config', '--get', 'core.sshCommand'], { allow: [1] })).stdout.trim();
  const env = { ...signInEnv(platform, configured), GIT_ALLOW_PROTOCOL: isFolder ? 'file' : 'https:http:ssh:git' };
  const overNetwork = async (args: string[], limitMs: number): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut: boolean }> => {
    const child = await runner.start(repo, args, env, [...session.overrides, [`remote.${remote}.mirror`, 'false']]);
    let stdout = '';
    let stderr = '';
    child.onStdout(chunk => (stdout = (stdout + Buffer.from(chunk).toString()).slice(-MAX_KEPT)));
    child.onStderr(chunk => (stderr = (stderr + Buffer.from(chunk).toString()).slice(-MAX_KEPT)));
    child.stdin.end();
    let timedOut = false;
    const stop = () => void child.kill().catch(() => {});
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, limitMs);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    try {
      const exit = await child.exit;
      return { ok: exit.code === 0 && !signal.aborted, stdout, stderr: exit.error ?? stderr, timedOut };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  };

  const ref = `refs/heads/${place.branch}`;
  const looked = await overNetwork(['ls-remote', '--refs', '--upload-pack=git-upload-pack', '--', remote, ref], Math.min(timeoutMs, LOOK_TIMEOUT_MS));
  if (looked.timedOut) return no('timeout');
  if (!looked.ok) return no(pushProblemIn('', looked.stderr).problem, pushProblemIn('', looked.stderr).detail);
  const there = looked.stdout.split(/\r?\n/).map(line => line.split('\t')).find(([, name]) => name === ref)?.[0] ?? null;
  const known = there === null ? null : await shaAt(session, there);
  /** So that the next list starts where the remote really is. */
  const remember = async (sha: Sha | null) => void (await session.run(sha === null ? ['update-ref', '-d', tracking] : ['update-ref', tracking, sha], { allow: 'any' }));

  if (there === null) {
    if (fromSha !== null) {
      await remember(null);
      return no('changed');
    }
  } else {
    if (known === null) return no('remote_ahead');
    if (await isAncestor(headSha, known)) {
      await remember(known);
      return { ok: true, already: true };
    }
    if (!(await isAncestor(known, headSha))) return no('remote_ahead');
    if (fromSha !== null && !(await isAncestor(fromSha, known))) {
      await remember(known);
      return no('changed');
    }
  }

  const args = ['push', '--porcelain', '--no-verify', '--no-follow-tags', '--no-signed', '--recurse-submodules=no', '--receive-pack=git-receive-pack', '--', remote, `${headSha}:${ref}`];
  const pushed = await overNetwork(args, timeoutMs);
  if (pushed.timedOut) return no('timeout');
  if (!pushed.ok) {
    const { problem, detail } = pushProblemIn(pushed.stdout, pushed.stderr);
    return no(problem, detail);
  }
  await remember(headSha);
  return { ok: true, already: false };
};
