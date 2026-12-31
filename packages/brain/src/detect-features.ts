import { MAX_NAME } from './limits.ts';
import type { Steps } from './slices.ts';
import { baseOf, compare, dirOf, makeId, oneLine } from './text.ts';
import type { Feature, FileEntry } from './types.ts';

/** Folders that only hold other parts. */
const CONTAINERS = new Set(
  'src source sources lib libs app apps packages pkg internal cmd crates modules features plugins projects services assets scripts main java kotlin com org code addons'.split(' '),
);
/** Of those, the ones whose own name says nothing about their content. What lies directly in them belongs to the folder above. */
const WRAPPERS = new Set('src source sources main java kotlin com org code'.split(' '));
/** No part of their own: they belong to the folder they lie in. */
const TESTS = new Set('test tests __tests__ __test__ spec specs e2e testing fixtures __mocks__ __snapshots__'.split(' '));
/** Code in there shows something, but nothing runs it. */
const DOCS = new Set(['docs', 'doc', 'documentation']);

/** A larger folder is split when it has parts of its own. */
const MAX_FILES = 80;
/** Fewer files are no feature by themselves, unless the folder is a package. */
const MIN_FILES = 3;
const MAX_FEATURES = 200;

export interface FeatureInput {
  entries: readonly FileEntry[];
  projectName: string;
}

const deepestFirst = (a: string, b: string): number => b.split('/').length - a.split('/').length || compare(a, b);

interface Folder {
  path: string;
  /** Code files in it and below. */
  code: number;
  children: Folder[];
}

/** Code that a person wrote here. Settings and texts join a feature, but don't make one. */
const isCode = ({ path, language, skipped }: FileEntry): boolean =>
  language !== null && language !== 'markdown' && skipped !== 'generated' && skipped !== 'binary' && !/\.config\.\w+$/.test(path);

const isHidden = (path: string): boolean => path.startsWith('.') || path.includes('/.');

/**
 * One rule that an owner can predict: a file belongs to the nearest folder above it that is a
 * feature. Imports have no say in it, because a file that uses something is not a part of it.
 *
 * Features are all packages, and the parts of the project: the folders at the top and those in
 * containers such as `src/` and `features/`. A part with more than MAX_FILES code files is split
 * into its folders. A folder with fewer than MIN_FILES counts to the one above it. Files at the
 * very top belong to no feature, unless there is enough code among them.
 *
 * Ids depend on the folder only, so adding a file doesn't rename features.
 */
export function* detectFeatures({ entries, projectName }: FeatureInput): Steps<Feature[]> {
  const { files, packages, descriptions } = yield* sortOut(entries);
  const groups = yield* findGroups(yield* buildTree(files), packages);

  const members = new Map([...groups].map(group => [group, [] as FileEntry[]]));
  const nearest = (dir: string): string => {
    while (!groups.has(dir)) dir = dirOf(dir);
    return dir;
  };
  for (const entry of files) {
    yield;
    members.get(nearest(dirOf(entry.path)))!.push(entry);
  }
  const giveUp = (group: string): FileEntry[] => {
    const own = members.get(group)!;
    groups.delete(group);
    members.delete(group);
    return own;
  };
  // From the inside out, so that several small folders can be enough together.
  for (const group of [...groups].sort(deepestFirst)) {
    yield;
    if (group === '' || packages.has(group) || members.get(group)!.filter(isCode).length >= MIN_FILES) continue;
    const own = giveUp(group);
    members.get(nearest(dirOf(group)))!.push(...own);
  }
  const atTop = members.get('')!.filter(isCode).length;
  const hasTop = atTop >= (members.size === 1 ? 1 : MIN_FILES);

  const bySize = [...groups].filter(group => group !== '').sort((a, b) => members.get(b)!.length - members.get(a)!.length || compare(a, b));
  for (const group of bySize.slice(hasTop ? MAX_FEATURES - 1 : MAX_FEATURES).sort(deepestFirst)) {
    yield;
    const own = giveUp(group);
    const above = nearest(dirOf(group));
    // At the top they would only pile up. Without a feature, search still finds them.
    if (above !== '') members.get(above)!.push(...own);
  }
  if (!hasTop) members.delete('');

  const kept = [...members].sort(([a], [b]) => compare(a, b));
  const names = featureNames(kept.map(([group]) => group), projectName);
  return kept.map(([group, own]) => ({
    id: makeId('f', `folder:${group}`),
    name: names.get(group)!,
    description: (group === '' ? undefined : descriptions.get(group)) ?? null,
    source: 'detected',
    root: group,
    globs: [group === '' ? '**' : `${group}/**`],
    files: own.map(({ path }) => path).sort(compare),
  }));
}

function* sortOut(entries: readonly FileEntry[]): Steps<{ files: FileEntry[]; packages: Set<string>; descriptions: Map<string, string> }> {
  const skillFolders = new Set<string>();
  for (const { path, skill } of entries) {
    yield;
    if (skill && dirOf(path) !== '') skillFolders.add(dirOf(path));
  }
  const isOutside = (path: string): boolean => {
    if (isHidden(path) || DOCS.has(path.split('/', 1)[0]!.toLowerCase())) return true;
    // Scripts and templates inside a skill belong to the skill.
    if (skillFolders.size > 0) for (let dir = dirOf(path); dir !== ''; dir = dirOf(dir)) if (skillFolders.has(dir)) return true;
    return false;
  };
  const files: FileEntry[] = [];
  const packages = new Set<string>();
  const descriptions = new Map<string, string>();
  for (const entry of entries) {
    yield;
    if (isOutside(entry.path)) continue;
    files.push(entry);
    const dir = dirOf(entry.path);
    // The manifest at the very top is the project itself.
    if (dir !== '' && entry.manifest && entry.manifest.kind !== 'tsconfig') packages.add(dir);
    if (entry.manifest?.description) descriptions.set(dir, entry.manifest.description);
    else if (entry.intro && !descriptions.has(dir)) descriptions.set(dir, entry.intro);
  }
  return { files, packages, descriptions };
}

function* buildTree(files: readonly FileEntry[]): Steps<Folder> {
  const folders = new Map<string, Folder>();
  const folder = (path: string): Folder => {
    let found = folders.get(path);
    if (!found) {
      found = { path, code: 0, children: [] };
      folders.set(path, found);
      if (path !== '') folder(dirOf(path)).children.push(found);
    }
    return found;
  };
  const root = folder('');
  for (const entry of files) {
    yield;
    const dir = dirOf(entry.path);
    folder(dir);
    if (!isCode(entry)) continue;
    for (let at = dir; ; at = dirOf(at)) {
      folder(at).code++;
      if (at === '') break;
    }
  }
  return root;
}

/** The folders that can be features. '' is always one of them. */
function* findGroups(root: Folder, packages: ReadonlySet<string>): Steps<Set<string>> {
  const groups = new Set(['']);
  // `isPart`: the folder above is split, so this one stands for itself.
  const stack = root.children.map(folder => ({ folder, isPart: true, isTop: true }));
  while (stack.length > 0) {
    yield;
    const { folder, isPart, isTop } = stack.pop()!;
    const name = baseOf(folder.path).toLowerCase();
    const isPackage = packages.has(folder.path);
    if (TESTS.has(name) && !isPackage) {
      // A package in there is only a sample.
      if (isTop) groups.add(folder.path);
      continue;
    }
    if (isPackage || (isPart && !WRAPPERS.has(name))) groups.add(folder.path);
    const isSplit = (isPart || isPackage) && (folder.code > MAX_FILES || (CONTAINERS.has(name) && !isPackage));
    // Also into folders that stay whole: a package inside of them is a feature of its own.
    stack.push(...folder.children.map(child => ({ folder: child, isPart: isSplit, isTop: false })));
  }
  return groups;
}

/** From the folder: `packages/provider-claude/src` -> Provider claude. The parent is added when two are alike. */
function featureNames(groups: readonly string[], projectName: string): Map<string, string> {
  const parts = new Map(groups.map(group => {
    const all = group.split('/').filter(part => part !== '');
    const own = all.filter(part => !WRAPPERS.has(part.toLowerCase()));
    return [group, own.length > 0 ? own : all.slice(-1)] as const;
  }));
  const count = new Map<string, number>();
  const last = (group: string): string => parts.get(group)!.at(-1)?.toLowerCase() ?? '';
  for (const group of groups) count.set(last(group), (count.get(last(group)) ?? 0) + 1);
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const group of groups) {
    const own = parts.get(group)!;
    // Beside other features, the project's name would say that this one is all of it.
    let name = own.length > 0 ? readable(own.at(-1)!) : groups.length === 1 ? projectName : 'Top level';
    if (count.get(last(group))! > 1 && own.length > 1) name += ` (${readable(own.at(-2)!)})`;
    if (used.has(name)) name = `${name} [${oneLine(group, 200)}]`;
    used.add(name);
    names.set(group, name);
  }
  return names;
}

const readable = (part: string): string => {
  // Git allows almost any character in a folder name, and this name is shown and given to agents.
  const words = oneLine(part.replace(/[-_]+/g, ' ').trim() || part, MAX_NAME) || 'Unnamed folder';
  return words[0]!.toUpperCase() + words.slice(1);
};
