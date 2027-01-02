import { createHash } from 'node:crypto';
import { OrcError, type DiffFile, type DiffPage, type Sha } from '@orc/contracts';
import { parseFiles } from './parse.ts';
import type { Run } from './runner.ts';

/** Two or three screens of a large change. Agents ask for smaller pages. */
export const DEFAULT_PAGE_CHARS = 60_000;
/** Files whose patches are made by one Git command. */
const BATCH_FILES = 100;
const BATCH_LINES = 2_000;
/** Windows allows about 32,000 characters for a whole command line. */
const BATCH_PATH_CHARS = 12_000;
const TOO_LARGE = '\\ The rest of this change is too large to show\n';

/**
 * The attributes come from an empty tree instead of the files in the repository. Otherwise an
 * agent could mark its source files as binary, and the review would not show their changes.
 */
const attributes = (sha: Sha) => ({
  GIT_ATTR_SOURCE:
    sha.length === 40 ? '4b825dc642cb6eb9a060e54bf8d69288fbee4904' : '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
});

const RENAMES = ['--find-renames=50%', '-l1000'];
const SAFE = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=none'];

/** The files from `start` that share a command. The same for every page, so an offset into its output stays valid. */
const batchAt = (files: readonly DiffFile[], start: number): DiffFile[] => {
  const batch: DiffFile[] = [];
  let lines = 0;
  let chars = 0;
  for (const file of files.slice(start, start + BATCH_FILES)) {
    lines += (file.added ?? 0) + (file.removed ?? 0);
    chars += file.path.length + (file.oldPath?.length ?? 0) + 6;
    const first = batch[0];
    // Together with other files, Git could pair up renames differently from the full list.
    if (first && (lines > BATCH_LINES || chars > BATCH_PATH_CHARS || (first.oldPath === null) !== (file.oldPath === null))) break;
    batch.push(file);
  }
  return batch;
};

/** Where to cut `text` so that at most `room` characters stay, at the end of a line if there is one. */
const cutAt = (text: string, from: number, room: number): number => {
  if (text.length - from <= room) return text.length;
  const line = text.lastIndexOf('\n', from + room - 1) + 1;
  if (line > from) return line;
  const end = from + Math.max(room, 2);
  const splitsCharacter = /[\uD800-\uDBFF]/.test(text[end - 1]!);
  return splitsCharacter ? end - 1 : end;
};

const scopeOf = (from: Sha, to: Sha, path: string | undefined): string => createHash('sha256').update([from, to, path ?? ''].join('\0')).digest('hex').slice(0, 12);

/** Whether a page between these two ended with this cursor, so that reading can go on there. */
export const isCursorOf = (cursor: string, from: Sha, to: Sha, path?: string): boolean => cursor.endsWith(`.${scopeOf(from, to, path)}`);

const parseCursor = (cursor: string, scope: string): { index: number; offset: number } => {
  const [, index, offset, of] = /^(\d{1,9})\.(\d{1,9})\.([0-9a-f]{12})$/.exec(cursor) ?? [];
  if (of === undefined) throw new OrcError('invalid', 'Not a valid cursor');
  if (of !== scope) throw new OrcError('stale', 'This cursor belongs to another version of the diff. Start again without a cursor');
  return { index: Number(index), offset: Number(offset) };
};

export const listFiles = async (run: Run, from: Sha, to: Sha): Promise<DiffFile[]> => {
  const { stdout } = await run(['diff-tree', '-r', '-z', '--raw', '--numstat', ...RENAMES, ...SAFE, from, to], { env: attributes(from) });
  return parseFiles(stdout);
};

export interface DiffOptions {
  path?: string;
  cursor?: string;
  pageChars?: number;
  hides?: (path: string) => boolean;
}

/** Joined together, the patches of all pages are the complete patch. A page can begin inside a file. */
export const diffPage = async (
  run: Run,
  from: Sha,
  to: Sha,
  { path, cursor, pageChars, hides = () => false }: DiffOptions & { pageChars: number },
): Promise<DiffPage> => {
  const files = await listFiles(run, from, to);
  const asked = path === undefined ? files : files.filter(file => file.path === path);
  if (path !== undefined && asked.length === 0) throw new OrcError('not_found', `This file has not changed: ${path}`);

  const namesOf = ({ path: name, oldPath }: DiffFile): string[] => (oldPath === null ? [name] : [oldPath, name]);
  const hidden = files.flatMap(namesOf).filter(hides);
  // Git takes the name of a file also for a folder, and one that holds a hidden file can have taken its place.
  const shown = hidden.length === 0 ? asked : asked.filter(file => !namesOf(file).some(name => hidden.some(other => other === name || other.startsWith(`${name}/`))));

  const scope = scopeOf(from, to, path);
  let { index, offset } = cursor === undefined ? { index: 0, offset: 0 } : parseCursor(cursor, scope);
  let patch = '';
  while (index < shown.length && patch.length < pageChars) {
    const batch = batchAt(shown, index);
    const renames = batch[0]!.oldPath === null ? ['--no-renames'] : RENAMES;
    const paths = batch.flatMap(namesOf);
    const { stdout, truncated } = await run(
      ['diff-tree', '-r', '-p', '--unified=3', '--inter-hunk-context=0', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short', ...renames, ...SAFE, from, to, '--', ...paths],
      { env: attributes(from), mayTruncate: true },
    );
    const text = truncated ? stdout.slice(0, stdout.lastIndexOf('\n') + 1) + TOO_LARGE : stdout;
    if (offset > text.length) throw new OrcError('invalid', 'Not a valid cursor');
    const end = cutAt(text, offset, pageChars - patch.length);
    patch += text.slice(offset, end);
    if (end < text.length) {
      offset = end;
      break;
    }
    index += batch.length;
    offset = 0;
  }
  return { baseSha: from, headSha: to, files, patch, nextCursor: index < shown.length ? `${index}.${offset}.${scope}` : null };
};
