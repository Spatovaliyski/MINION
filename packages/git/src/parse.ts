import type { DiffFile } from '@orc/contracts';

export interface WorktreeEntry {
  path: string;
  /** Without refs/heads/. Null when detached. */
  branch: string | null;
  head: string | null;
  /** Not the same as having no branch, which Git also reports when it can't read HEAD. */
  detached: boolean;
  bare: boolean;
  /** The reason, which may be empty. Null when not locked. */
  locked: string | null;
}

/** Reads `git worktree list --porcelain -z`. The main working tree comes first. */
export const parseWorktrees = (output: string): WorktreeEntry[] =>
  output
    .split('\0\0')
    .filter(block => block !== '')
    .map(block => {
      const lines = new Map(
        block.split('\0').map((line): [string, string] => {
          const space = line.indexOf(' ');
          return space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
        }),
      );
      return {
        path: lines.get('worktree') ?? '',
        branch: lines.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
        head: lines.get('HEAD') ?? null,
        detached: lines.has('detached'),
        bare: lines.has('bare'),
        locked: lines.get('locked') ?? null,
      };
    });

/** Reads `git status --porcelain=v1 -z --no-renames`. */
export const parseStatus = (output: string): { code: string; path: string }[] =>
  output
    .split('\0')
    .filter(line => line !== '')
    .map(line => ({ code: line.slice(0, 2), path: line.slice(3) }));

const STATUS: Record<string, DiffFile['status']> = { A: 'A', D: 'D', R: 'R' };

/** Reads `git diff-tree --raw --numstat -z`: first a raw record for each file, then a count for each. */
export const parseFiles = (output: string): DiffFile[] => {
  const fields = output.split('\0');
  const files = new Map<string, DiffFile>();
  let i = 0;
  while (fields[i]?.startsWith(':')) {
    const letter = fields[i++]!.split(' ')[4]![0]!;
    const oldPath = letter === 'R' ? fields[i++]! : null;
    const path = fields[i++]!;
    // T, a file that became a link, has no letter of its own in the contract.
    files.set(path, { path, oldPath, status: STATUS[letter] ?? 'M', added: null, removed: null });
  }
  while (fields[i]) {
    const [added = '-', removed = '-', ...rest] = fields[i++]!.split('\t');
    let path = rest.join('\t');
    if (path === '') {
      path = fields[i + 1]!;
      i += 2;
    }
    const file = files.get(path);
    if (file && added !== '-') Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  return [...files.values()];
};
