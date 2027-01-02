import { lstat, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { OrcError, type DiffFile } from '@orc/contracts';
import { listFiles } from './diff.ts';
import { parseStatus } from './parse.ts';
import type { Runner, SafeSession, Session } from './runner.ts';

const exists = (file: string) => lstat(file).then(() => true, () => false);

/** What Git says on Windows when another program holds a file open. Goes away by itself. */
export const isHeldOpen = (stderr: string): boolean => /unable to (?:unlink|create|write)|Permission denied|Invalid argument/i.test(stderr);

export const statusOf = async (session: SafeSession) =>
  parseStatus((await session.run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty', '--no-renames'])).stdout);

/** An index entry can be marked so that Git no longer reports changes to its file. */
export const revealHiddenFiles = async (session: SafeSession): Promise<void> => {
  const sparse = session.config.some(({ scope, key, value }) => scope !== 'command' && key === 'core.sparsecheckout' && value === 'true');
  const lines = (await session.run(['ls-files', '-v', '-z'])).stdout.split('\0');
  const reveal = async (option: string, isHidden: (tag: string) => boolean) => {
    const files = lines.filter(line => line !== '' && isHidden(line[0]!)).map(line => `${line.slice(2)}\0`);
    if (files.length > 0) await session.run(['update-index', option, '-z', '--stdin'], { input: files.join('') });
  };
  await reveal('--no-assume-unchanged', tag => tag >= 'a' && tag <= 'z');
  if (!sparse) await reveal('--no-skip-worktree', tag => tag.toUpperCase() === 'S');
};

/** Every file with uncommitted work, submodules included. Those are opened one by one, with their own overrides. */
export const dirtyFiles = async (runner: Runner, session: SafeSession): Promise<string[]> => {
  const dirty = (await statusOf(session)).map(entry => entry.path);
  if (await exists(path.join(session.root, '.gitmodules'))) {
    const index = await session.run(['ls-files', '--stage', '-z']);
    for (const line of index.stdout.split('\0')) {
      const folder = line.startsWith('160000 ') ? line.slice(line.indexOf('\t') + 1) : null;
      if (folder === null || !(await exists(path.join(session.root, folder, '.git')))) continue;
      const inside = await dirtyFiles(runner, await runner.openSafely(path.join(session.root, folder)));
      dirty.push(...inside.map(file => `${folder}/${file}`));
    }
  }
  return [...new Set(dirty)].sort();
};

/** A link to nothing leads nowhere, so nothing can come in through it. */
const leadsOut = async (root: string, folder: string): Promise<boolean> => {
  const place = path.join(root, folder);
  if (!(await lstat(place).catch(() => null))?.isSymbolicLink()) return false;
  const target = await realpath(place).catch(() => null);
  if (target === null) return false;
  const way = path.relative(await realpath(root), target);
  return path.isAbsolute(way) || way.split(path.sep)[0] === '..';
};

/** The folders on the way to these files that are links and lead outside `root`. */
export const linksOut = async (root: string, files: readonly string[]): Promise<string[]> => {
  const known = new Map<string, boolean>();
  for (const file of files) {
    for (let end = file.indexOf('/'); end > 0; end = file.indexOf('/', end + 1)) {
      const folder = file.slice(0, end);
      const out = known.get(folder) ?? (await leadsOut(root, folder));
      known.set(folder, out);
      if (out) break;
    }
  }
  return [...known].flatMap(([folder, out]) => (out ? [folder] : [])).sort();
};

/**
 * Git for Windows walks through a junction as if it were a folder. Files behind one that leads
 * out of the worktree could be anybody's, so they are neither committed nor written to.
 */
export const refuseLinksOut = async (session: Session, files: readonly string[]): Promise<void> => {
  const links = await linksOut(session.root, files);
  if (links.length === 0) return;
  throw new OrcError(
    'rule_broken',
    `These links lead to folders outside this worktree, so Git can't go on. Delete the links themselves, not what is behind them: ${links.join(', ')}`,
    { links },
  );
};

/**
 * Undoes what an update of a checkout wrote before it failed half way, which happens on Windows
 * when another program holds one of the files open. Only touches files that were clean before and
 * now have exactly the content of the new commit, or are gone, so nothing anyone wrote is lost.
 */
export const putBack = async (session: SafeSession, files: readonly DiffFile[], to: string, dirtyBefore: ReadonlySet<string>): Promise<void> => {
  const after = (await statusOf(session)).map(entry => entry.path);
  const changed = new Map(files.flatMap(file => [[file.path, file.status !== 'A' && file.status !== 'R'] as const, ...(file.oldPath === null ? [] : [[file.oldPath, true] as const])]));
  const touched = after.filter(file => !dirtyBefore.has(file) && changed.has(file) && !file.includes('\n'));
  if (touched.length === 0) return;

  const tree = await session.run(['ls-tree', '-r', '-z', '--full-tree', to]);
  const wanted = new Map(
    tree.stdout.split('\0').map((line): [string, string] => [line.slice(line.indexOf('\t') + 1), line.split(/[ \t]/)[2] ?? '']),
  );
  const present: string[] = [];
  const restore: string[] = [];
  for (const file of touched) ((await exists(path.join(session.root, file))) ? present : restore).push(file);
  if (present.length > 0) {
    const hashes = (await session.run(['hash-object', '--stdin-paths'], { input: `${present.join('\n')}\n` })).stdout.trim().split('\n');
    for (const [i, file] of present.entries()) {
      if (hashes[i]?.trim() !== wanted.get(file)) continue;
      if (changed.get(file)) restore.push(file);
      else await unlink(path.join(session.root, file)).catch(() => {});
    }
  }
  const tracked = restore.filter(file => changed.get(file));
  // The index still describes the old commit.
  if (tracked.length > 0) await session.run(['checkout-index', '--force', '-z', '--stdin'], { input: tracked.map(file => `${file}\0`).join(''), allow: 'any' });
};

/**
 * Takes a worktree back to `head`, its last commit, after a merge of `base` that was not completed.
 * Tracked files are restored; a new one is deleted only when it is exactly the one of `base`.
 */
export const dropMerge = async (session: SafeSession, head: string, base: string): Promise<void> => {
  // First Git forgets the merge. If it still knew of it with the files already back, the next
  // commit would count as a merge of `base` without containing anything of it.
  await session.run(['merge', '--quit']);
  await session.run(['read-tree', '--reset', '-u', head], { allow: 'any' });
  await putBack(session, await listFiles(session.run, head, base), base, new Set());
};

/**
 * Conflicts whose path is a folder now, which Git can't add. Forgets the file when a worker put a
 * folder in its place. A submodule that isn't here can't be resolved by editing files at all.
 */
export const settleFolders = async (session: SafeSession, conflicts: readonly string[]): Promise<Set<string>> => {
  const isFolder = (file: string) => lstat(path.join(session.root, file)).then(info => info.isDirectory(), () => false);
  const folders: string[] = [];
  for (const file of conflicts) if (await isFolder(file)) folders.push(file);
  if (folders.length === 0) return new Set();

  const unmerged = (await session.run(['ls-files', '--unmerged', '-z'])).stdout.split('\0');
  const modules = new Set(unmerged.filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1)));
  const missing: string[] = [];
  for (const folder of folders) if (modules.has(folder) && !(await exists(path.join(session.root, folder, '.git')))) missing.push(folder);
  if (missing.length > 0) {
    throw new OrcError(
      'rule_broken',
      `Both sides moved these submodules to another commit: ${missing.join(', ')}. Choose one with "git update-index --cacheinfo 160000,<commit>,<folder>"`,
      { submodules: missing },
    );
  }
  const replaced = folders.filter(folder => !modules.has(folder));
  if (replaced.length > 0) {
    await session.run(['update-index', '--force-remove', '-z', '--stdin'], { input: replaced.map(file => `${file}\0`).join('') });
  }
  return new Set(replaced);
};
