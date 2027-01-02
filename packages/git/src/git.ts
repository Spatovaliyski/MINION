import { lstat, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME, APP_SLUG, OrcError, type DiffPage, type FfResult, type GitPort, type Platform, type PushChoice, type Sha } from '@orc/contracts';
import { clone, type CloneOptions, type CloneResult } from './clone.ts';
import { DEFAULT_PAGE_CHARS, diffPage, listFiles, type DiffOptions } from './diff.ts';
import { dirtyFiles, dropMerge, isHeldOpen, putBack, refuseLinksOut, revealHiddenFiles, settleFolders, statusOf } from './files.ts';
import { firstCommit, isUnborn, looseFiles, type FirstCommit, type LooseFiles } from './first.ts';
import { copyIgnored, listCopyCandidates } from './ignored.ts';
import { createSerializer } from './lock.ts';
import type { WorktreeEntry } from './parse.ts';
import { pagePlace, type PagePlace } from './page.ts';
import { push, pushPlace, type PushOptions, type PushPlace, type PushResult } from './push.ts';
import { folderKey } from './paths.ts';
import { createRunner, failure, WRITE_TIMEOUT_MS, type SafeSession, type Session, SHA } from './runner.ts';
import { takeSnapshot, type Snapshot } from './snapshot.ts';
import { createTransfer, type Transfer } from './transfer.ts';
import { changedPaths, listFolder, listPaths, type FolderEntry } from './treeFiles.ts';
import { CHECK_LOCK, createWorktrees, UNFINISHED } from './worktrees.ts';

export interface GitOptions {
  platform: Pick<Platform, 'exec' | 'findProgram' | 'minimalEnv' | 'removeDir' | 'spawn'>;
  /** The path from the settings, read again for each command. */
  gitPath?: () => string | null;
  /** Author and committer of every commit made here. */
  identity?: { name: string; email: string };
  pageChars?: number;
  /** How long to wait for programs that still use a worktree which is to be removed. */
  removeWaitMs?: number;
}

/** What the daemon needs besides the port. */
export interface Git extends GitPort, Transfer {
  /**
   * With `branch`, refuses with `rule_broken` unless the worktree is on exactly this branch, and
   * `details` holds `expected` and `actual` (null when on none). An agent can switch branches in
   * its worktree, and its work would land on the wrong one.
   */
  commitAll(cwd: string, message: string, branch?: string): Promise<Sha | null>;
  /**
   * Ignored files of the owner's checkout that `copyIgnored` would take, at most 200, `.env` files
   * first. Leaves out folders that tools fill, such as node_modules. Names only.
   */
  copyCandidates(repo: string): Promise<string[]>;
  /**
   * After a crash, before `mergeBaseInto` is repeated: takes the worktree back to its last commit,
   * whatever the interrupted merge of `base` left. Changes nothing when that merge was complete.
   * Never once a worker has begun to resolve conflicts, because it drops what the worker did.
   */
  undoMerge(cwd: string, base: Sha): Promise<void>;
  /** Whether a merge is open in this folder, for example with conflicts that a worker resolves. */
  isMerging(cwd: string): Promise<boolean>;
  /**
   * Merges the commit `onto` into the commit `sha`, as `mergeBaseInto` does, but touches no branch and no
   * folder. `sha` itself when it has all of `onto` already.
   */
  mergeCommits(repo: string, sha: Sha, onto: Sha, message: string): Promise<{ ok: true; sha: Sha } | { ok: false }>;
  /**
   * What merging `onto` into `sha` would give, without a commit. With conflicts, the files that have them, and a tree that holds
   * both sides with markers, as a worker would get it.
   */
  joinTree(repo: string, sha: Sha, onto: Sha): Promise<{ tree: Sha; conflicts: string[] }>;
  /** How many commits each side has that the other lacks. */
  distance(repo: string, sha: Sha, base: Sha): Promise<{ ahead: number; behind: number }>;
  /**
   * A new branch on `onto` with one commit that takes a merge out again: the difference between `before` and `merge`. Touches no folder.
   * `nothing`: that isn't in there any more. `conflict`: later commits changed the same places. Then there is no branch.
   */
  takeOut(repo: string, what: { merge: Sha; before: Sha; onto: Sha; branch: string; message: string }): Promise<{ ok: true; sha: Sha } | { ok: false; why: 'nothing' | 'conflict'; files: string[] }>;
  /** Into an empty folder, from an address that `cloneAddressProblem` allows. Never asks for anything. */
  clone(address: string, folder: string, options: CloneOptions): Promise<CloneResult>;
  /** Where this branch would be pushed to. Asks no remote, so it says what this computer knows. */
  pushPlace(repo: string, branch: string): Promise<PushPlace>;
  /** Where a browser shows this repository, by the remote that `branch` follows, or else the first one. Asks no remote. */
  pagePlace(repo: string, branch: string): Promise<PagePlace>;
  /** Whether `dir` is a worktree of `repo` still. Without `dir`: whether `repo` is the top folder of a repository still. */
  isFolderOf(repo: string, dir?: string): Promise<boolean>;
  /** The newest `limit` commits that `to` has and `from` lacks, newest first, and how many there are. All of `to` when `from` is null. */
  unpushed(repo: string, from: Sha | null, to: Sha, limit: number): Promise<{ commits: { sha: Sha; parents: Sha[]; subject: string }[]; count: number }>;
  /** The only thing here that sends anything away. Exactly what the owner was shown, never with force. Never asks for anything. */
  push(repo: string, branch: string, choice: PushChoice, options: PushOptions): Promise<PushResult>;
  /**
   * After `receiveCommits`, for a project that now belongs to this computer: its base branch is at `to`. In a repository without a commit it is
   * made and checked out. Otherwise it only moves forward, as with `fastForward`.
   */
  settleBase(repo: string, branch: string, to: Sha): Promise<FfResult>;
  /**
   * What the worktree `dir`, or `repo` itself, holds now, for looking only. Null when it is no worktree of `repo`, or not ready yet. Files over 5 MB and what
   * can't be read are as in the last commit. Waits for nobody, and nobody has to wait for it, so it may run while an agent works there.
   */
  snapshot(repo: string, dir: string): Promise<Snapshot | null>;
  /** What one folder of a commit or tree holds. `folder`: from the top, with "/", and '' for the top. Null when it isn't there. */
  listFolder(repo: string, sha: Sha, folder: string): Promise<FolderEntry[] | null>;
  /** The paths of all files of a commit or tree, links included, in Git's order. */
  listPaths(repo: string, sha: Sha): Promise<string[]>;
  /** Paths that differ between two commits or trees, both names of a rename. */
  changedPaths(repo: string, from: Sha, to: Sha): Promise<string[]>;
  /** As in the port. `hides`: files whose content may not be shown. They are in `files`, and the patch leaves them out. */
  diff(repo: string, from: Sha, to: Sha, options?: DiffOptions): Promise<DiffPage>;
  /** Whether the repository whose top folder this is has no commit at all. */
  isUnborn(folder: string): Promise<boolean>;
  /** Of a folder without a repository or without a commit, which stays as it is. Null when there is too much to list. */
  looseFiles(folder: string, exclude: readonly string[]): Promise<LooseFiles | null>;
  /** Makes the first commit, of these files, and the repository where there is none. */
  firstCommit(folder: string, commit: FirstCommit): Promise<void>;
}

/** Not the owner's name: the history shows which commits the app made. */
const IDENTITY = { name: APP_NAME, email: `${APP_SLUG}@localhost` };

const WRITE = { timeoutMs: WRITE_TIMEOUT_MS };
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

/** For the few small files that are read again and again, such as the project's configuration. */
const MAX_KEPT_FILES = 200;
const MAX_KEPT_CHARS = 256 * 1024;

const requireSha = (...shas: string[]) => {
  for (const sha of shas) if (!SHA.test(sha)) throw new OrcError('invalid', `Not a full commit SHA: ${sha}`);
};
const requireBranch = (branch: string) => {
  if (!/^[^-\s][^\s]*$/.test(branch)) throw new OrcError('invalid', `Not a valid branch name: ${branch}`);
};

/**
 * Where a branch of the project folder is, from Git's own file and without starting a program.
 * The daemon asks this all the time. Null when only Git can tell: for a worktree, a branch that
 * is packed or stands for another one, another way to store branches, or a name with odd parts.
 */
const branchOnDisk = async (repo: string, branch: string): Promise<Sha | null> => {
  if (!/^[\p{L}\p{N}_-]+(?:[./][\p{L}\p{N}_-]+)*$/u.test(branch)) return null;
  const gitDir = path.join(repo, '.git');
  try {
    if (!(await stat(gitDir)).isDirectory()) return null;
    const sha = (await readFile(path.join(gitDir, 'refs', 'heads', ...branch.split('/')), 'utf8')).trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
};

const ifNotFound = (error: unknown): null => {
  if (error instanceof OrcError && error.code === 'not_found') return null;
  throw error;
};

/** The files that Git names, each on its own line after a tab, when it refuses to overwrite them. */
const filesInMessage = (stderr: string): string[] =>
  stderr.split(/\r?\n/).filter(line => line.startsWith('\t')).map(line => line.slice(1).replace(/\/$/, ''));

export const createGit = ({ platform, gitPath, identity = IDENTITY, pageChars = DEFAULT_PAGE_CHARS, removeWaitMs = 10_000 }: GitOptions): Git => {
  const runner = createRunner({ platform, identity, ...(gitPath ? { gitPath } : {}) });
  const serialize = createSerializer();
  const worktrees = createWorktrees({ platform, removeWaitMs });

  /** The configuration is read when it is this job's turn, not when the job was queued. */
  const write = async <T>(cwd: string, job: (session: SafeSession) => Promise<T>): Promise<T> => {
    const session = await runner.open(cwd);
    return serialize(session.repoKey, async () => job(await runner.makeSafe(session)));
  };

  /** Committing or merging in the owner's own checkout would take their unfinished work along. */
  const requireLinked = (session: Session) => {
    if (!session.linked) throw new OrcError('invalid', `This is the project folder itself, not a worktree: ${session.root}`);
  };

  const refSha = async (session: Session, ref: string): Promise<Sha | null> => {
    const result = await session.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allow: [1] });
    return result.code === 0 ? result.stdout.trim() : null;
  };
  const headSha = async (session: Session): Promise<Sha> => {
    const sha = await refSha(session, 'HEAD');
    if (sha === null) throw new OrcError('not_found', `This repository has no commit yet: ${session.root}`);
    return sha;
  };
  const inProgress = async (session: Session): Promise<boolean> => {
    for (const ref of IN_PROGRESS) if ((await refSha(session, ref)) !== null) return true;
    return false;
  };
  const isAncestor = async (session: Session, ancestor: Sha, descendant: Sha): Promise<boolean> =>
    (await session.run(['merge-base', '--is-ancestor', ancestor, descendant], { allow: [1] })).code === 0;

  /**
   * Null on a detached HEAD. Follows a branch that only stands for another one, because that
   * other one is where a commit would go.
   */
  const currentBranch = async (session: Session): Promise<string | null> => {
    const head = await session.run(['symbolic-ref', '--quiet', 'HEAD'], { allow: [1] });
    return head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, '') : null;
  };
  const requireOnBranch = async (session: Session, expected: string) => {
    const actual = await currentBranch(session);
    if (actual === expected) return;
    throw new OrcError(
      'rule_broken',
      `Nothing was committed, because this worktree is on ${actual === null ? 'no branch' : `the branch ${actual}`} instead of ${expected}`,
      { expected, actual },
    );
  };
  /** Commits on a detached HEAD belong to no branch and would be lost with the worktree. */
  const hasLooseCommits = async (session: Session): Promise<boolean> => {
    if ((await currentBranch(session)) !== null) return false;
    const refs = await session.run(['for-each-ref', '--count=1', '--contains', await headSha(session), '--format=%(refname)']);
    return refs.stdout.trim() === '';
  };

  /** A commit never changes, so neither does a file in it, nor that it has none of that name. */
  const committed = new Map<string, { text: string | null }>();
  const readCommitted = async (repo: string, sha: Sha, file: string): Promise<string | null> => {
    const tree = await runner.run(repo, ['ls-tree', '-z', '--full-tree', sha, file]);
    const [meta = '', name] = (tree.stdout.split('\0')[0] ?? '').split('\t');
    const [, type, blob] = meta.split(' ');
    if (name !== file || type !== 'blob' || !blob) return null;
    return (await runner.run(repo, ['cat-file', 'blob', blob])).stdout;
  };

  const fastForward: GitPort['fastForward'] = (repo, branch, from, to) =>
    write(repo, async session => {
      requireSha(from, to);
      requireBranch(branch);
      const ref = `refs/heads/${branch}`;
      const current = async (): Promise<Sha> => {
        const sha = await refSha(session, ref);
        if (sha === null) throw new OrcError('not_found', `There is no branch ${branch}`);
        return sha;
      };
      const before = await current();
      // Also when a call before a crash had already done it.
      if (before === to) return { ok: true };
      const isForward = await isAncestor(session, from, to);
      if (before !== from) {
        // The owner may have committed on top of what an earlier call had already done.
        if (isForward && (await isAncestor(session, to, before))) return { ok: true };
        return { ok: false, why: 'base_moved', actual: before };
      }
      if (!isForward) throw new OrcError('invalid', `This is not a fast-forward of ${branch}`);

      const all = await worktrees.list(session);
      const rebasing = await worktrees.rebasing(session, all, branch);
      if (rebasing) {
        const inside = await runner.openSafely(rebasing.path).catch(ifNotFound);
        if (!inside) throw new OrcError('conflict', `${branch} is being rebased in a folder that is not usable now: ${rebasing.path}`);
        return { ok: false, why: 'dirty_checkout', files: await dirtyFiles(runner, inside), checkout: rebasing.path };
      }
      const holders = all.filter(entry => entry.branch === branch);
      const present: WorktreeEntry[] = [];
      for (const entry of holders) {
        if ((await folderKey(entry.path)) !== null) present.push(entry);
        else if (entry.locked !== null) throw new OrcError('conflict', `${branch} is checked out in a folder that can't be reached now: ${entry.path}`);
      }
      if (present.length > 1) throw new OrcError('conflict', `${branch} is checked out in more than one folder: ${present.map(entry => entry.path).join(', ')}`);
      const checkout = present[0]?.path;

      if (checkout === undefined) {
        const moved = await session.run(['update-ref', '-m', `${APP_SLUG}: merge`, ref, to, from], { allow: 'any' });
        if (moved.code === 0) return { ok: true };
        const actual = await current();
        if (actual !== from) return { ok: false, why: 'base_moved', actual };
        throw failure(`move ${branch}`, moved);
      }

      const owner = await runner.openSafely(checkout);
      const dirtyBefore = await dirtyFiles(runner, owner);
      const merge = await owner.run(
        // Without --no-overwrite-ignore Git replaces ignored files, such as the owner's .env, without a word.
        ['merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '--no-stat', '--no-verify-signatures', to],
        { ...WRITE, allow: 'any' },
      );
      const after = await current();
      if (after === to) return { ok: true };
      if (after !== from) return { ok: false, why: 'base_moved', actual: after };
      if (merge.code === 0) throw new OrcError('conflict', `Another branch was checked out in ${checkout} during the merge`);

      const files = filesInMessage(merge.stderr);
      if (files.length > 0) return { ok: false, why: 'dirty_checkout', files, checkout };
      if (await inProgress(owner)) return { ok: false, why: 'dirty_checkout', files: dirtyBefore, checkout };
      await putBack(owner, await listFiles(owner.run, from, to), to, new Set(dirtyBefore));
      if (isHeldOpen(merge.stderr)) {
        throw new OrcError('busy', `Another program holds files open in ${checkout}. ${failure('update them', merge).message}`);
      }
      throw failure(`fast-forward ${branch}`, merge);
    });

  return {
    ...createTransfer({ platform, runner, worktrees, write }),
    clone: (address, folder, options) => clone(runner, platform, address, folder, options),
    pushPlace: (repo, branch) => {
      requireBranch(branch);
      return pushPlace(runner, repo, branch);
    },
    pagePlace: (repo, branch) => {
      requireBranch(branch);
      return pagePlace(runner, repo, branch);
    },
    isFolderOf: async (repo, dir) => {
      const project = await runner.open(repo).catch(ifNotFound);
      if (project === null || dir === undefined) return project !== null;
      // A link in its place could lead anywhere, and an agent can make one.
      if ((await lstat(dir).catch(() => null))?.isDirectory() !== true) return false;
      const worktree = await runner.open(dir).catch(ifNotFound);
      return worktree !== null && worktree.linked && worktree.repoKey === project.repoKey;
    },
    push: (repo, branch, choice, options) => {
      requireBranch(branch);
      requireSha(choice.headSha, ...(choice.fromSha === null ? [] : [choice.fromSha]));
      return push(runner, platform, repo, branch, choice, options);
    },
    unpushed: async (repo, from, to, limit) => {
      requireSha(to, ...(from === null ? [] : [from]));
      const range = from === null ? [to] : [to, `^${from}`];
      const { stdout } = await runner.run(repo, ['log', `--max-count=${limit}`, '--topo-order', '--no-show-signature', '--format=%H%x00%P%x00%s', ...range, '--']);
      const commits = stdout.split('\n').filter(line => line !== '').map(line => {
        const [sha = '', parents = '', subject = ''] = line.split('\0');
        return { sha, parents: parents.split(' ').filter(Boolean), subject };
      });
      const count = commits.length < limit ? commits.length : Number((await runner.run(repo, ['rev-list', '--count', ...range, '--'])).stdout.trim());
      return { commits, count };
    },
    snapshot: (repo, dir) => takeSnapshot(runner, repo, dir),
    listFolder: async (repo, sha, folder) => {
      requireSha(sha);
      return listFolder(runner, repo, sha, folder);
    },
    listPaths: async (repo, sha) => {
      requireSha(sha);
      return listPaths(runner, repo, sha);
    },
    changedPaths: async (repo, from, to) => {
      requireSha(from, to);
      return changedPaths(runner, repo, from, to);
    },
    isUnborn: folder => isUnborn(runner, folder),
    looseFiles: (folder, exclude) => looseFiles(runner, folder, exclude),
    firstCommit: (folder, commit) => firstCommit(runner, platform, folder, commit),

    inspect: async folder => {
      if ((await folderKey(folder)) === null) return null;
      const top = await runner.run(folder, ['rev-parse', '--show-toplevel'], { allow: 'any' });
      if (top.code !== 0) {
        if (/not a git repository|must be run in a work tree|cannot use bare repository/.test(top.stderr)) return null;
        // For example a folder that belongs to another user. The owner can solve that, so it must not look like "no repository".
        throw failure('read this repository', top);
      }
      const root = top.stdout.trimEnd();
      const head = await runner.run(root, ['symbolic-ref', '--quiet', 'HEAD'], { allow: [1] });
      const branches = await runner.run(root, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads']);
      return {
        root,
        currentBranch: head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, '') : null,
        branches: branches.stdout.split('\n').map(line => line.trim()).filter(line => line !== ''),
      };
    },

    head: async (cwd, ref = 'HEAD') => {
      requireBranch(ref);
      const onDisk = ref === 'HEAD' || SHA.test(ref) ? null : await branchOnDisk(cwd, ref);
      if (onDisk !== null) return onDisk;
      const quick = await runner.commitAt(cwd, ref === 'HEAD' || SHA.test(ref) ? ref : `refs/heads/${ref}`);
      if (quick !== null) return quick;
      const session = await runner.open(cwd);
      // Git itself prefers a tag of the same name, so an agent could redirect "main" with a tag.
      const sha = (ref === 'HEAD' || SHA.test(ref) ? null : await refSha(session, `refs/heads/${ref}`)) ?? (await refSha(session, ref));
      if (sha === null) throw new OrcError('not_found', `There is no commit at ${ref}`);
      return sha;
    },

    readFileAt: async (repo, sha, file) => {
      requireSha(sha);
      const key = `${repo}\0${sha}\0${file}`;
      const known = committed.get(key);
      if (known !== undefined) return known.text;
      const text = await readCommitted(repo, sha, file);
      if ((text?.length ?? 0) <= MAX_KEPT_CHARS) {
        if (committed.size >= MAX_KEPT_FILES) committed.delete(committed.keys().next().value as string);
        committed.set(key, { text });
      }
      return text;
    },

    addWorktree: (repo, dir, branch, base) =>
      write(repo, async session => {
        requireSha(base);
        requireBranch(branch);
        const there = await worktrees.makeRoom(session, dir);
        // An earlier call did this, but the daemon stopped before it could note it down.
        if (there?.branch === branch) return;
        if (there) throw new OrcError('conflict', `Another worktree is already in ${dir}`);

        if ((await refSha(session, `refs/heads/${branch}`)) !== null) {
          const elsewhere = (await worktrees.list(session)).find(entry => entry.branch === branch);
          if (elsewhere) throw new OrcError('conflict', `The branch ${branch} is already checked out in ${elsewhere.path}`);
          await session.run(['worktree', 'add', '--quiet', dir, branch], WRITE);
          return;
        }
        const added = await session.run(['worktree', 'add', '--quiet', '--no-track', '-b', branch, dir, base], { ...WRITE, allow: 'any' });
        if (added.code !== 0) {
          // Otherwise the next attempt would reuse it with an old base. Only deleted while it still is at `base`.
          await session.run(['update-ref', '-d', `refs/heads/${branch}`, base], { allow: 'any' });
          throw failure('create the worktree', added);
        }
      }),

    removeWorktree: (repo, dir) =>
      write(repo, async session => {
        await worktrees.requirePlace(dir);
        const found = await worktrees.at(session, dir);
        const present = (await folderKey(dir)) !== null;
        if (!found) {
          if (present) throw new OrcError('invalid', `This is not a worktree of the project: ${dir}`);
          return { removed: true, dirty: false };
        }
        const { entry, main } = found;
        if (main) throw new OrcError('invalid', 'The project folder itself is never removed');
        if (entry.locked !== null && entry.locked !== UNFINISHED) throw new OrcError('conflict', `This worktree is locked: ${dir}`);

        if (present && entry.locked === null) {
          const worktree = await runner.openSafely(dir);
          if (worktree.repoKey !== session.repoKey) throw new OrcError('conflict', `This worktree now points to another repository: ${dir}`);
          await revealHiddenFiles(worktree);
          if ((await dirtyFiles(runner, worktree)).length > 0 || (await inProgress(worktree)) || (await hasLooseCommits(worktree))) {
            return { removed: false, dirty: true };
          }
        }
        return { removed: await worktrees.remove(session, dir, entry), dirty: false };
      }),

    addCheckWorktree: (repo, dir, sha) =>
      write(repo, async session => {
        requireSha(sha);
        // Also one of our own: it holds what earlier gates left, so it has to be removed first.
        if (await worktrees.makeRoom(session, dir)) throw new OrcError('conflict', `Another worktree is already in ${dir}`);
        await session.run(['worktree', 'add', '--quiet', '--detach', '--lock', '--reason', CHECK_LOCK, dir, sha], WRITE);
      }),

    leaveBranch: (repo, gitDir, sha) =>
      write(repo, async session => {
        requireSha(sha);
        await session.run([`--git-dir=${gitDir}`, 'update-ref', '--no-deref', 'HEAD', sha]);
      }),

    isSparse: async repo => {
      const session = await runner.open(repo);
      return (await session.run(['config', '--type=bool', '--get', 'core.sparseCheckout'], { allow: [1] })).stdout.trim() === 'true';
    },

    missingFrom: async (repo, base, sha) => {
      requireSha(base);
      requireSha(sha);
      const session = await runner.openSafely(repo);
      const { stdout } = await session.run(['cherry', '-v', '--abbrev=40', base, sha]);
      return [...stdout.matchAll(/^\+ ([0-9a-f]{40,}) (.*?)\r?$/gm)].map(([, id = '', subject = '']) => ({ sha: id, subject }));
    },

    removeCheckWorktree: (repo, dir) =>
      write(repo, async session => {
        await worktrees.requirePlace(dir);
        const present = (await folderKey(dir)) !== null;
        const found = await worktrees.at(session, dir);
        if (!found) {
          if (present) throw new OrcError('invalid', `This is not a worktree of the project: ${dir}`);
          return true;
        }
        const { entry, main } = found;
        if (main) throw new OrcError('invalid', 'The project folder itself is never removed');
        if (entry.branch !== null) throw new OrcError('conflict', `This worktree is on the branch ${entry.branch}, so it is not removed: ${dir}`);
        if (!entry.detached || entry.locked !== CHECK_LOCK) throw new OrcError('invalid', `This worktree was not made for checks: ${dir}`);
        // What Git lists can be out of date. The folder has the last word, unless a gate broke its link to Git.
        const inside = present ? await runner.open(dir).catch(ifNotFound) : null;
        if (inside && (inside.repoKey !== session.repoKey || (await currentBranch(inside)) !== null)) {
          throw new OrcError('conflict', `This folder now belongs to a branch or another repository, so it is not removed: ${dir}`);
        }
        return worktrees.remove(session, dir, entry);
      }),

    copyIgnored: (repo, dir, files) =>
      write(repo, async session => {
        const worktree = await runner.openSafely(dir);
        requireLinked(worktree);
        if (worktree.repoKey !== session.repoKey) throw new OrcError('invalid', `This is not a worktree of the project: ${dir}`);
        return copyIgnored(session, worktree, files);
      }),

    copyCandidates: async repo => listCopyCandidates(await runner.openSafely(repo)),

    status: async cwd => ({ dirty: await dirtyFiles(runner, await runner.openSafely(cwd)) }),

    commitAll: (cwd, message, branch) =>
      write(cwd, async session => {
        requireLinked(session);
        // Git refuses a message with a NUL, and an agent may have written it.
        const text = message.replaceAll('\0', '');
        if (text.trim() === '') throw new OrcError('invalid', 'A commit needs a message');
        if (branch !== undefined) await requireOnBranch(session, branch);
        await revealHiddenFiles(session);
        // One that is already deleted in the index needs nothing more, and Git refuses it when a folder has taken its place.
        const found = (await statusOf(session)).filter(change => change.code !== 'D ');
        // A deleted file brings nothing in, unless only the other side of a merge deleted it.
        await refuseLinksOut(session, found.filter(change => !/^[^UD]D$/.test(change.code)).map(change => change.path));
        const settled = await settleFolders(session, found.filter(change => /U|AA|DD/.test(change.code)).map(change => change.path));
        const changes = found.filter(change => !settled.has(change.path));
        const nested = changes.filter(change => change.code === '??' && change.path.endsWith('/')).map(change => change.path);
        if (nested.length > 0) {
          // Git would record only a pointer, and the files would be lost with the worktree.
          throw new OrcError('rule_broken', `These folders contain a Git repository of their own, so their files can't be committed: ${nested.join(', ')}`, { folders: nested });
        }
        if (changes.length > 0) {
          // Not `git add`, which runs `git status` inside submodules, where their own configuration can start programs.
          const added = await session.run(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], {
            ...WRITE,
            input: changes.map(change => `${change.path}\0`).join(''),
            allow: 'any',
          });
          if (added.code !== 0) {
            // A program that still writes to a file goes away by itself. Other reasons need the worker or the owner.
            const inUse = /Permission denied|resource busy/i.test(added.stderr);
            throw new OrcError(inUse ? 'busy' : 'rule_broken', failure('add every file', added).message);
          }
          // Names that Git refuses, such as nul on Windows, are only skipped with a message.
          const skipped = [...added.stderr.matchAll(/^Ignoring path (.+?)\r?$/gm)].map(match => match[1]!);
          if (skipped.length > 0) {
            throw new OrcError('rule_broken', `Git can't record files with these names, so delete or rename them: ${skipped.join(', ')}`, { files: skipped });
          }
        }
        const merging = (await refSha(session, 'MERGE_HEAD')) !== null;
        const staged = (await session.run(['diff-index', '--cached', '--quiet', 'HEAD', '--'], { allow: [1] })).code === 1;
        if (!merging && !staged) return null;
        await session.run(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '--no-signoff', '--no-status', '--cleanup=whitespace', '--file=-'], { ...WRITE, input: text });
        return headSha(session);
      }),

    mergeBaseInto: (cwd, base, { keepConflicts = false } = {}) =>
      write(cwd, async session => {
        requireSha(base);
        requireLinked(session);
        // Undoing a failed merge could otherwise not tell the two apart.
        if ((await inProgress(session)) || (await dirtyFiles(runner, session)).length > 0) {
          throw new OrcError('conflict', 'This worktree has uncommitted changes. Commit them before merging');
        }
        // Only files that differ can be written, so other links are in nobody's way.
        const differ = await session.run(['diff-tree', '-r', '-z', '--name-only', '--no-renames', 'HEAD', base]);
        await refuseLinksOut(session, differ.stdout.split('\0'));
        const merge = await session.run(
          ['merge', '--quiet', '--no-edit', '--ff', '--commit', '--no-squash', '--no-stat', '--no-log', '--no-autostash', '--no-verify', '--no-gpg-sign', '--no-verify-signatures', '--no-signoff', '--strategy=ort', base],
          { ...WRITE, allow: 'any' },
        );
        if (merge.code === 0) return { ok: true, sha: await headSha(session) };

        const unmerged = (await session.run(['ls-files', '--unmerged', '-z'])).stdout.split('\0').filter(line => line !== '');
        const conflicts = [...new Set(unmerged.map(line => line.slice(line.indexOf('\t') + 1)))].sort();
        if (conflicts.length > 0 && keepConflicts) return { ok: false, conflicts };
        // Git itself can't undo a conflict between a file and a folder, or a merge that stopped while it wrote files.
        const undone = (await refSha(session, 'MERGE_HEAD')) !== null && (await session.run(['merge', '--abort'], { ...WRITE, allow: 'any' })).code === 0;
        if (!undone) await dropMerge(session, await headSha(session), base);
        if (conflicts.length > 0) return { ok: false, conflicts };
        const failed = failure('merge the base branch', merge);
        throw isHeldOpen(merge.stderr) ? new OrcError('busy', `Another program holds files open in ${session.root}. ${failed.message}`) : failed;
      }),

    mergeCommits: (repo, sha, onto, message) =>
      write(repo, async session => {
        requireSha(sha, onto);
        if (await isAncestor(session, onto, sha)) return { ok: true, sha };
        const merge = await session.run(['merge-tree', '--write-tree', '--no-messages', '--name-only', sha, onto], { ...WRITE, allow: [1] });
        if (merge.code !== 0) return { ok: false };
        const commit = await session.run(['commit-tree', merge.stdout.trim(), '-p', sha, '-p', onto], { input: message });
        return { ok: true, sha: commit.stdout.trim() };
      }),

    joinTree: (repo, sha, onto) =>
      write(repo, async session => {
        requireSha(sha, onto);
        const merge = await session.run(['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', sha, onto], { ...WRITE, allow: [1] });
        const [tree = '', ...conflicts] = merge.stdout.split('\0').filter(part => part !== '');
        return { tree, conflicts: merge.code === 0 ? [] : conflicts.toSorted() };
      }),

    distance: async (repo, sha, base) => {
      requireSha(sha, base);
      const { stdout } = await runner.run(repo, ['rev-list', '--left-right', '--count', `${sha}...${base}`]);
      const [ahead = 0, behind = 0] = stdout.trim().split(/\s+/).map(Number);
      return { ahead, behind };
    },

    takeOut: (repo, { merge, before, onto, branch, message }) =>
      write(repo, async session => {
        requireSha(merge, before, onto);
        requireBranch(branch);
        const ref = `refs/heads/${branch}`;
        await session.run(['check-ref-format', ref]);
        if (!(await isAncestor(session, merge, onto))) return { ok: false, why: 'nothing', files: [] };
        const treeOf = async (sha: Sha) => (await session.run(['rev-parse', '--verify', `${sha}^{tree}`])).stdout.trim();
        // As if somebody had gone back to the files before the merge, right after it: then the merge is what both sides share.
        const back = await session.run(['commit-tree', await treeOf(before), '-p', merge], { input: message });
        const result = await session.run(['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', onto, back.stdout.trim()], { ...WRITE, allow: [1] });
        const [tree = '', ...files] = result.stdout.split('\0').filter(part => part !== '');
        if (result.code !== 0) return { ok: false, why: 'conflict', files };
        if (tree === (await treeOf(onto))) return { ok: false, why: 'nothing', files: [] };
        const sha = (await session.run(['commit-tree', tree, '-p', onto], { input: message })).stdout.trim();
        await session.run(['update-ref', '-m', `${APP_SLUG}: take back`, ref, sha, '0'.repeat(sha.length)]);
        return { ok: true, sha };
      }),

    undoMerge: (cwd, base) =>
      write(cwd, async session => {
        requireSha(base);
        requireLinked(session);
        const differ = await session.run(['diff-tree', '-r', '-z', '--name-only', '--no-renames', 'HEAD', base]);
        await refuseLinksOut(session, differ.stdout.split('\0'));
        await dropMerge(session, await headSha(session), base);
      }),

    isMerging: cwd => write(cwd, async session => (await refSha(session, 'MERGE_HEAD')) !== null),

    fastForward,

    settleBase: async (repo, branch, to) => {
      requireSha(to);
      requireBranch(branch);
      const from = await write(repo, async session => {
        const ref = `refs/heads/${branch}`;
        const there = await refSha(session, ref);
        if (there !== null) return there;
        await session.run(['check-ref-format', ref]);
        const isNew = (await refSha(session, 'HEAD')) === null;
        await session.run(['update-ref', '-m', `${APP_SLUG}: received`, ref, to, '0'.repeat(to.length)]);
        // The owner's files stay on the branch they are on.
        if (isNew) await session.run(['checkout', '--quiet', '--no-overwrite-ignore', branch, '--'], WRITE);
        return to;
      });
      return fastForward(repo, branch, from, to);
    },

    isAncestor: async (repo, ancestor, descendant) => {
      requireSha(ancestor, descendant);
      return isAncestor(await runner.open(repo), ancestor, descendant);
    },

    mergeBase: async (repo, a, b) => {
      requireSha(a, b);
      const result = await runner.run(repo, ['merge-base', a, b], { allow: [1] });
      return result.code === 0 ? result.stdout.trim() : null;
    },

    log: async (repo, from, to, limit) => {
      requireSha(from, to);
      if (limit < 1) return [];
      const { stdout } = await runner.run(repo, ['log', '-z', `--max-count=${Math.floor(limit)}`, '--format=%H %s', '--no-show-signature', '--no-patch', '--no-color', `${from}..${to}`]);
      return stdout.split('\0').filter(line => line !== '').map(line => ({ sha: line.slice(0, line.indexOf(' ')), subject: line.slice(line.indexOf(' ') + 1) }));
    },

    diff: async (repo, from, to, options = {}) => {
      requireSha(from, to);
      return diffPage((args, runOptions) => runner.run(repo, args, runOptions), from, to, { ...options, pageChars: options.pageChars ?? pageChars });
    },
  };
};
