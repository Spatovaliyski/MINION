import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_NAME, APP_SLUG, OrcError, type Platform } from '@orc/contracts';
import { linksOut } from './files.ts';
import { WRITE_TIMEOUT_MS, type Runner } from './runner.ts';

/** What a folder without a repository holds. Paths are relative, with forward slashes. */
export interface LooseFiles {
  /** Neither ignored nor excluded. One that ends in a slash is a repository of its own. */
  files: string[];
  /** By the .gitignore files and the owner's settings. A folder ends in a slash. */
  ignored: string[];
  /** By `exclude` and not ignored already. */
  excluded: string[];
  /** Folders that are links leading outside. Their files are not in `files`. */
  links: string[];
}

export interface FirstCommit {
  /** Exactly these, as `looseFiles` named them. */
  files: readonly string[];
  /** Lines for .gitignore. */
  ignore: readonly string[];
}

const WRITE = { timeoutMs: WRITE_TIMEOUT_MS };

/** Whether the repository of this folder has nothing yet: its branch has no commit, and there is no other. */
export const isUnborn = async (runner: Runner, folder: string): Promise<boolean> => {
  const head = await runner.run(folder, ['symbolic-ref', '--quiet', 'HEAD'], { allow: [1] });
  if (head.code !== 0) return false;
  return (await runner.run(folder, ['for-each-ref', '--count=1'])).stdout.trim() === '';
};

/** Git names a folder that holds nothing but what is left out, and the folder in it as well. */
const innermost = (names: readonly string[]): string[] => names.filter(name => !name.endsWith('/') || !names.some(other => other !== name && other.startsWith(name)));

/**
 * Asks Git with a repository that lives elsewhere, so that looking changes nothing in the folder
 * and the folder's own rules count exactly as they will later. Null when there is too much to list.
 */
export const looseFiles = async (runner: Runner, folder: string, exclude: readonly string[]): Promise<LooseFiles | null> => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), `${APP_SLUG}-look-`));
  try {
    await runner.run(scratch, ['init', '--quiet']);
    let isCut = false;
    const list = async (...args: string[]): Promise<string[]> => {
      const at = [`--git-dir=${path.join(scratch, '.git')}`, `--work-tree=${folder}`];
      const result = await runner.run(folder, [...at, 'ls-files', '-z', '--others', ...args], { mayTruncate: true });
      isCut ||= result.truncated;
      return result.stdout.split('\0').filter(name => name !== '');
    };
    const excludes = exclude.map(pattern => `--exclude=${pattern}`);
    // The rules that a repository without a commit keeps to itself count too.
    const local = path.join(folder, '.git', 'info', 'exclude');
    const standard = ['--exclude-standard', ...(existsSync(local) ? [`--exclude-from=${local}`] : [])];
    const all = await list(...standard, ...excludes);
    const ignored = await list(...standard, '--ignored', '--directory');
    const matched = exclude.length > 0 ? await list('--ignored', '--directory', ...excludes) : [];
    if (isCut) return null;
    const excluded = matched.filter(name => !ignored.some(known => name === known || (known.endsWith('/') && name.startsWith(known))));
    const links = await linksOut(folder, all);
    const files = all.filter(name => !links.some(link => name.startsWith(`${link}/`)));
    return { files, ignored: innermost(ignored), excluded: innermost(excluded), links };
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
};

/**
 * Makes the repository, where there is none, and its first commit. When anything fails the folder
 * is as it was.
 */
export const firstCommit = async (runner: Runner, platform: Pick<Platform, 'removeDir'>, folder: string, { files, ignore }: FirstCommit): Promise<void> => {
  const gitDir = path.join(folder, '.git');
  const isThere = (await lstat(gitDir).catch(() => null)) !== null;
  if (isThere && !(await isUnborn(runner, folder))) throw new OrcError('conflict', `There is a repository in this folder already: ${folder}`);
  const ignoreFile = path.join(folder, '.gitignore');
  const info = ignore.length > 0 ? await lstat(ignoreFile).catch(() => null) : null;
  // Writing through a link would change a file somewhere else.
  if (info && !info.isFile()) throw new OrcError('rule_broken', 'The .gitignore of this folder is not an ordinary file');
  const before = info ? await readFile(ignoreFile) : null;
  const indexFile = path.join(gitDir, 'index');
  const staged = isThere && existsSync(indexFile) ? await readFile(indexFile) : null;
  let isChanged = false;
  try {
    if (!isThere) await runner.run(folder, ['init', '--quiet', '--initial-branch=main']);
    if (ignore.length > 0) {
      const old = before?.toString() ?? '';
      const end = old.includes('\r\n') ? '\r\n' : '\n';
      const gap = old === '' ? '' : old.endsWith('\n') ? end : `${end}${end}`;
      isChanged = true;
      await writeFile(ignoreFile, Buffer.concat([before ?? Buffer.alloc(0), Buffer.from(`${gap}# Kept out of the first commit by ${APP_NAME}${end}${ignore.join(end)}${end}`)]));
    }
    const session = await runner.openSafely(folder);
    // Whatever was staged before would get into the commit without having been shown.
    if (isThere) await rm(indexFile, { force: true });
    // One that was there and is ignored stays out, as it was.
    const list = isChanged && before === null && !files.includes('.gitignore') ? [...files, '.gitignore'] : files;
    if (list.length > 0) {
      // Not `git add`, which would take whatever has appeared since the owner looked.
      const added = await session.run(['update-index', '--add', '-z', '--stdin'], { ...WRITE, input: list.map(file => `${file}\0`).join('') });
      const skipped = [...added.stderr.matchAll(/^Ignoring path (.+?)\r?$/gm)].map(match => match[1]!);
      if (skipped.length > 0) throw new OrcError('rule_broken', `Git can't record files with these names, so rename them: ${skipped.join(', ')}`);
    }
    await session.run(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '--no-signoff', '--no-status', '--allow-empty', '--file=-'], { ...WRITE, input: 'First commit\n' });
  } catch (error) {
    if (!isThere) await platform.removeDir(gitDir, folder);
    else await (staged === null ? rm(indexFile, { force: true }) : writeFile(indexFile, staged));
    if (isChanged) await (before === null ? rm(ignoreFile, { force: true }) : writeFile(ignoreFile, before));
    throw error;
  }
};
