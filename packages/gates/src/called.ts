/**
 * What the gates and the setup start: the files that their commands name, and those that the
 * package.json scripts behind them name. Reads words and not shell syntax, so it finds too much
 * rather than too little. What those files load in turn stays unseen.
 */
import { posix } from 'node:path';
import type { ProjectConfig } from '@orc/contracts';

/** No system opens a longer path, and very long ones take very long to read. */
const MAX_WORD = 4096;

const clean = (text: string) => text.replaceAll('\\', '/').normalize('NFC').toLowerCase();

const wordsOf = (command: string): string[] =>
  // Quoted texts whole as well: a path can contain spaces.
  [...(command.match(/[^\s&|;<>()"'=]+/g) ?? []), ...(command.match(/"[^"]+"|'[^']+'/g) ?? []).map(text => text.slice(1, -1))]
    .filter(word => word.length <= MAX_WORD)
    .map(clean);

const withHooks = (name: string) => [name, `pre${name}`, `post${name}`];

/** Run by every install. */
const INSTALL_SCRIPTS = ['install', 'prepare'].flatMap(withHooks);
/** Short names that npm and pnpm know. `it` and `cit` install first. */
const SHORT_FOR_TEST = new Set(['t', 'tst', 'it', 'cit', 'install-test', 'install-ci-test']);
/** Past this many patterns, one that fits every script takes their place. It keeps the time in bounds. */
const MAX_PATTERNS = 100;

interface Manifest {
  /** With a slash at the end, or empty for the top folder. */
  dir: string;
  scripts: [name: string, command: string][];
  programs: [name: string, file: string][];
}

const textEntries = (value: unknown): [string, string][] =>
  typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, text]): [string, string][] => (typeof text === 'string' ? [[key.toLowerCase(), text]] : []))
    : [];

/** Nothing for a file that npm couldn't read either. */
const readManifest = (path: string, text: string): Manifest => {
  const dir = clean(path.slice(0, path.lastIndexOf('/') + 1));
  let value: unknown = null;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    // Its scripts can't run.
  }
  const { name, scripts, bin } = (value ?? {}) as Record<string, unknown>;
  const own = typeof name === 'string' ? clean(name.slice(name.lastIndexOf('/') + 1)) : '';
  return { dir, scripts: textEntries(scripts), programs: typeof bin === 'string' ? [[own, bin]] : textEntries(bin) };
};

/** The start of the script names that a word such as `lint:*` or `/^lint/` stands for. Null for anything else. */
const patternStart = (word: string): string | null => {
  if (/^\/.+\/$/.test(word)) return '';
  return word.includes('*') && !word.includes('/') && !word.startsWith('*.') ? word.slice(0, word.indexOf('*')) : null;
};

export interface Called {
  /** Lower-cased names of the scripts that count, and every word that could be one. */
  scripts: Set<string>;
  /** Paths, whole or only their end. */
  files: Set<string>;
  /** The same for names without an ending, and for Python modules with dots. */
  stems: Set<string>;
}

/** `manifests`: the text of each package.json by its path, as the base branch has it. */
export const findCalled = ({ gates, setup }: ProjectConfig, manifests: ReadonlyMap<string, string>): Called => {
  const called: Called = { scripts: new Set(), files: new Set(), stems: new Set() };
  /** Not reached yet, by name. Each one is taken out when it is, so a circle ends. */
  const waiting = new Map<string, { dir: string; command: string }[]>();
  const programs = new Map<string, string[]>();
  for (const [path, text] of manifests) {
    const manifest = readManifest(path, text);
    for (const [name, command] of manifest.scripts) {
      const same = waiting.get(name);
      if (same) same.push({ dir: manifest.dir, command });
      else waiting.set(name, [{ dir: manifest.dir, command }]);
    }
    for (const [name, file] of manifest.programs) programs.set(name, [...(programs.get(name) ?? []), posix.normalize(manifest.dir + clean(file))]);
  }

  const queue: { dir: string; command: string }[] = [];
  const reach = (name: string) => {
    for (const script of withHooks(name)) {
      const found = waiting.get(script);
      if (!found) continue;
      waiting.delete(script);
      called.scripts.add(script);
      for (const entry of found) queue.push(entry);
    }
  };
  const patterns = new Set<string>();
  const reachPattern = (start: string) => {
    if (patterns.has(start)) return;
    patterns.add(start);
    const wanted = patterns.size > MAX_PATTERNS ? '' : start;
    for (const name of [...waiting.keys()]) if (name.startsWith(wanted)) reach(name);
  };

  const readCommand = (dir: string, command: string): string[] => {
    const words = wordsOf(command);
    for (const word of words) {
      const bare = word.replace(/^(\.\.?\/)+/, '');
      const files = [bare, ...(dir === '' ? [] : [posix.normalize(dir + word)]), ...(programs.get(word) ?? [])];
      for (const file of files) {
        called.files.add(file);
        called.stems.add(file).add(file.replaceAll('.', '/'));
      }
      // Also `npm:lint` as in concurrently, and `app:lint` as in nx.
      for (const name of new Set([word, word.slice(word.indexOf(':') + 1)])) {
        reach(SHORT_FOR_TEST.has(name) ? 'test' : name);
        const start = patternStart(name);
        if (start !== null) reachPattern(start);
      }
    }
    return words;
  };

  for (const command of [...gates.map(gate => gate.run), setup ?? '']) {
    for (const word of readCommand('', command)) for (const name of withHooks(word)) called.scripts.add(name);
  }
  for (const name of INSTALL_SCRIPTS) reach(name);
  for (let next = queue.pop(); next; next = queue.pop()) readCommand(next.dir, next.command);
  return called;
};

const SCRIPT = /\.([cm]?[jt]s|py|sh|ps1|rb|gd)$/;

/** `path` in lower case. By its name, without its ending or as a Python module. */
export const isCalled = (path: string, { files, stems }: Called): boolean => {
  if (files.has(path)) return true;
  const stem = path.replace(SCRIPT, '');
  if (stem === path) return false;
  if (stems.has(stem) || stems.has(stem.replace(/\/__main__$/, ''))) return true;
  // A command can change the folder first, so the end of the path is enough.
  for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1)) {
    const end = stem.slice(at + 1);
    if (files.has(path.slice(at + 1)) || (end.includes('/') && stems.has(end))) return true;
  }
  return false;
};
