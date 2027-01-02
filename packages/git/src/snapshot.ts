import { lstat, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_SLUG, OrcError, type Sha } from '@orc/contracts';
import { linksOut, revealHiddenFiles, statusOf } from './files.ts';
import { failure, SHA, WRITE_TIMEOUT_MS, type Runner, type SafeSession } from './runner.ts';

/** What a worktree holds at one moment. */
export interface Snapshot {
  /** A tree: the last commit with what isn't committed, new files included. No branch leads to it, so Git deletes it some weeks later. */
  tree: Sha;
  head: Sha;
  /** The commit that is being merged into it, for example while a worker resolves conflicts. */
  mergeHead: Sha | null;
}

/** Each look stores the files it finds as objects. What a build leaves behind must not fill the disk with them. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ALL_BYTES = 50 * 1024 * 1024;
/** Each time Git names one file that it can't add, and stores nothing. */
const MAX_TRIES = 8;

const UNMERGED = /U|AA|DD/;

/** A file that can't be opened now, because a program holds it, would make Git give up on all of them. */
const isReadable = async (file: string): Promise<boolean> => {
  const handle = await open(file, 'r').catch(() => null);
  await handle?.close();
  return handle !== null;
};

/** The file that Git stopped at. */
const blamed = (stderr: string): string | null =>
  /^fatal: Unable to process path (.+?)\r?$/ms.exec(stderr)?.[1] ?? /^(?:fatal|error): (.+?): clean filter '.*' failed\r?$/m.exec(stderr)?.[1] ?? null;

/** Puts what can be added into the index of `session`, and leaves the rest as it was in the last commit. */
const addAll = async (session: SafeSession): Promise<void> => {
  const changes = (await statusOf(session)).filter(({ code, path: file }) => code !== 'D ' && !(code === '??' && file.endsWith('/')));
  const links = await linksOut(session.root, changes.map(change => change.path));
  const add: string[] = [];
  /** A tree can't hold a conflict, so one whose file can't be added is left out of it. */
  const drop: string[] = [];
  let room = MAX_ALL_BYTES;
  for (const { code, path: file } of changes) {
    const isUnmerged = UNMERGED.test(code);
    const skip = () => void (isUnmerged && drop.push(file));
    if (links.some(link => file.startsWith(`${link}/`))) {
      skip();
      continue;
    }
    const place = path.join(session.root, file);
    const info = await lstat(place).catch(() => null);
    if (info?.isFile()) {
      if (info.size > MAX_FILE_BYTES || info.size > room || !(await isReadable(place))) {
        skip();
        continue;
      }
      room -= info.size;
    } else if (info?.isDirectory() && isUnmerged) {
      skip();
      continue;
    }
    add.push(file);
  }

  let left = add;
  for (let tries = 1; left.length > 0; tries++) {
    // As in `commitAll`, and for the same reason not `git add`.
    const added = await session.run(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { timeoutMs: WRITE_TIMEOUT_MS, input: left.map(file => `${file}\0`).join(''), allow: 'any' });
    if (added.code === 0) break;
    const bad = blamed(added.stderr);
    if (bad === null || !left.includes(bad) || tries >= MAX_TRIES) throw failure('look at what has changed', added);
    left = left.filter(file => file !== bad);
    if (changes.some(({ code, path: file }) => file === bad && UNMERGED.test(code))) drop.push(bad);
  }
  if (drop.length > 0) await session.run(['update-index', '--force-remove', '-z', '--stdin'], { input: drop.map(file => `${file}\0`).join('') });
};

/**
 * Null when `dir` is neither `repo` nor a worktree of it, or is only being made. Only for looking: what can't be added is left out.
 * Works on a copy of the index, so neither the worktree nor its index is locked or changed, whatever its agent does meanwhile.
 */
export const takeSnapshot = async (runner: Runner, repo: string, dir: string): Promise<Snapshot | null> => {
  const ifGone = (error: unknown): null => {
    if (error instanceof OrcError && error.code === 'not_found') return null;
    throw error;
  };
  // A link in its place could lead anywhere, and an agent can make one.
  if ((await lstat(dir).catch(() => null))?.isDirectory() !== true) return null;
  const [project, found] = await Promise.all([runner.open(repo).catch(ifGone), runner.openAt(dir, ['HEAD^{commit}']).catch(ifGone)]);
  const head = found?.shas[0] ?? '';
  if (!project || !found || !SHA.test(head) || (dir !== repo && !found.session.linked) || found.session.repoKey !== project.repoKey) return null;
  // Not copied by the system: on Windows that would keep the worker's own Git from replacing it at this moment.
  const { gitDir } = found.session;
  const index = await readFile(path.join(gitDir, 'index')).catch(() => null);
  // Git writes it once all files are there.
  if (index === null) return null;
  const merging = (await readFile(path.join(gitDir, 'MERGE_HEAD'), 'utf8').catch(() => '')).split('\n')[0]!.trim();

  const scratch = await mkdtemp(path.join(os.tmpdir(), `${APP_SLUG}-look-`));
  try {
    const copy = path.join(scratch, 'index');
    await writeFile(copy, index);
    const safe = await runner.makeSafe(found.session);
    const session: SafeSession = {
      ...safe,
      // Without the second: Git could write a part of the index beside the real one.
      run: (args, options = {}) => safe.run(args, { ...options, env: { ...options.env, GIT_INDEX_FILE: copy }, config: [['core.splitIndex', 'false'], ...(options.config ?? [])] }),
    };
    await revealHiddenFiles(session);
    await addAll(session);
    const tree = (await session.run(['write-tree'])).stdout.trim();
    return { tree, head, mergeHead: SHA.test(merging) ? merging : null };
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
};
