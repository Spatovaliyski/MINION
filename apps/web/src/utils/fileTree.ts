export interface TreeEntry {
  kind: 'folder' | 'file';
  /** From the top, with "/". */
  path: string;
  name: string;
}

/** A line of the tree as it is on screen. */
export interface TreeRow extends TreeEntry {
  /** 1 for what lies at the top. */
  level: number;
  isOpen: boolean;
  /** Its place among those beside it, from 1, and how many they are. */
  position: number;
  of: number;
}

export interface FileFolders {
  /** Folders first, each kind by name. '' is the top. */
  in(folder: string): readonly TreeEntry[];
}

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The file or folder of this name, or something inside of it. */
export const isAt =
  (place: string) =>
  (path: string): boolean =>
    path === place || path.startsWith(`${place}/`);

/** All folders on the way to a path, the top one first and without the path itself. */
export const foldersAbove = (path: string): string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join('/'));

/** Sorts a folder when it is first looked into: a large project has far more of them than anybody opens. */
export const foldersOf = (paths: readonly string[]): FileFolders => {
  const content = new Map<string, TreeEntry[]>([['', []]]);
  const entriesOf = (folder: string): TreeEntry[] => {
    const known = content.get(folder);
    if (known) return known;
    const made: TreeEntry[] = [];
    content.set(folder, made);
    entriesOf(folderOf(folder)).push({ kind: 'folder', path: folder, name: nameOf(folder) });
    return made;
  };
  for (const path of paths) entriesOf(folderOf(path)).push({ kind: 'file', path, name: nameOf(path) });

  const sorted = new Set<string>();
  return {
    in: folder => {
      const entries = content.get(folder) ?? [];
      if (!sorted.has(folder)) {
        sorted.add(folder);
        entries.sort((a, b) => (a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1));
      }
      return entries;
    },
  };
};

/** What is on screen while these folders are open. One inside a closed folder keeps its state for later. */
export const rowsOf = (folders: FileFolders, open: ReadonlySet<string>): TreeRow[] => {
  const rows: TreeRow[] = [];
  const add = (folder: string, level: number) => {
    const entries = folders.in(folder);
    entries.forEach((entry, index) => {
      const isOpen = entry.kind === 'folder' && open.has(entry.path);
      rows.push({ ...entry, level, isOpen, position: index + 1, of: entries.length });
      if (isOpen) add(entry.path, level + 1);
    });
  };
  add('', 1);
  return rows;
};

/** The letters of `query` in this order, with anything between them. */
const hasInOrder = (text: string, query: string): boolean => {
  let at = -1;
  for (const letter of query) {
    at = text.indexOf(letter, at + 1);
    if (at < 0) return false;
  }
  return true;
};

/** Smaller is better, null for no match. */
const rankOf = (whole: string, query: string): number | null => {
  const name = nameOf(whole);
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (whole.includes(query)) return 3;
  if (hasInOrder(name, query)) return 4;
  return hasInOrder(whole, query) ? 5 : null;
};

/** In small letters. Of one list for as long as it is there, because each letter that is typed looks through all of them. */
const inSmall = new WeakMap<readonly string[], readonly string[]>();
const smallOf = (paths: readonly string[]): readonly string[] => {
  const small = inSmall.get(paths) ?? paths.map(path => path.toLowerCase());
  inSmall.set(paths, small);
  return small;
};

/** Puts it among the `limit` shortest, those of one length in the order they came. Sorting all of a large project at each letter would be felt. */
const addShort = (group: string[], path: string, limit: number): void => {
  if (group.length >= limit && path.length >= group.at(-1)!.length) return;
  let at = group.length;
  while (at > 0 && group[at - 1]!.length > path.length) at--;
  group.splice(at, 0, path);
  if (group.length > limit) group.pop();
};

/** What "go to file" finds, best first. "app.ts:20" also asks for a line. */
export const findFiles = (paths: readonly string[], typed: string, limit: number): { paths: string[]; line: number | null } => {
  const [, text = '', line] = /^(.*?)(?::(\d{0,7}))?$/s.exec(typed.trim()) ?? [];
  const query = text.toLowerCase().replaceAll('\\', '/').replace(/\s+/g, '');
  if (query === '') return { paths: [], line: null };
  const ranks: string[][] = [[], [], [], [], [], []];
  const small = smallOf(paths);
  for (const [index, path] of paths.entries()) {
    const rank = rankOf(small[index]!, query);
    if (rank !== null) addShort(ranks[rank]!, path, limit);
  }
  const found: string[] = [];
  for (const [rank, group] of ranks.entries()) {
    // Letters from all over a path fit almost anything, so they only count when nothing else does.
    if (found.length >= limit || (rank === ranks.length - 1 && found.length > 0)) break;
    found.push(...group.slice(0, limit - found.length));
  }
  return { paths: found, line: line ? Math.max(1, Number(line)) : null };
};

export type FileKind = 'code' | 'data' | 'text' | 'image' | 'script' | 'settings' | 'other';

const KINDS: Record<Exclude<FileKind, 'other'>, string> = {
  code: 'ts tsx js jsx mjs cjs mts cts vue svelte css scss sass less html htm py rb go rs java kt swift c h cc cpp hpp cs php lua gd dart scala sql r zig ex exs erl hs clj',
  data: 'json jsonc json5 csv tsv xml yaml yml toml lock',
  text: 'md mdx txt rst adoc log license',
  image: 'png jpg jpeg gif webp svg ico avif bmp',
  script: 'sh bash zsh fish ps1 psm1 bat cmd',
  settings: 'env ini cfg conf config properties editorconfig gitignore gitattributes npmrc dockerignore',
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([kind, ends]) => ends.split(' ').map(end => [end, kind as FileKind])));

/** Told by the end of the name alone, for its icon. */
export const kindOf = (path: string): FileKind => KIND_OF.get(nameOf(path).toLowerCase().split('.').at(-1)!) ?? 'other';
