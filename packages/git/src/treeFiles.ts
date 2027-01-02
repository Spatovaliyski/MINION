import { OrcError, type Sha } from '@orc/contracts';
import { failure, type Runner } from './runner.ts';

export interface FolderEntry {
  name: string;
  /** `link`: a symbolic link or a submodule, which has no text of its own. */
  kind: 'folder' | 'file' | 'link';
  /** The id of its content. */
  id: string;
}

const KINDS: Record<string, FolderEntry['kind']> = { '040000': 'folder', '120000': 'link', '160000': 'link' };
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A path as Git writes it in a commit, and nothing that leads elsewhere or that Windows reads in another way. */
const isPlainPath = (file: string): boolean => !CONTROL.test(file) && !file.includes('\\') && file.split('/').every(part => part !== '' && part !== '.' && part !== '..');

const names = (stdout: string): string[] => stdout.split('\0').filter(name => name !== '');

export const listPaths = async (runner: Runner, repo: string, sha: Sha): Promise<string[]> =>
  names((await runner.run(repo, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', sha])).stdout);

export const changedPaths = async (runner: Runner, repo: string, from: Sha, to: Sha): Promise<string[]> =>
  from === to ? [] : names((await runner.run(repo, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to])).stdout);

/** See `Git.listFolder`. Reads objects only, so neither a link nor an uncommitted file can get in. */
export const listFolder = async (runner: Runner, repo: string, sha: Sha, folder: string): Promise<FolderEntry[] | null> => {
  if (folder !== '' && !isPlainPath(folder)) throw new OrcError('invalid', 'Not a path inside of this project');
  // After the colon everything is the path. As an argument of its own it would be a pattern, or an option.
  const result = await runner.run(repo, ['ls-tree', '-z', '--full-tree', `${sha}:${folder}`], { allow: 'any' });
  if (result.code !== 0) {
    if (/Not a valid object name|not a tree object/i.test(result.stderr)) return null;
    throw failure('read a folder', result);
  }
  return result.stdout.split('\0').filter(line => line !== '').map(line => {
    const tab = line.indexOf('\t');
    const [mode = '', , id = ''] = line.slice(0, tab).split(' ');
    return { name: line.slice(tab + 1), kind: KINDS[mode] ?? 'file', id };
  });
};
