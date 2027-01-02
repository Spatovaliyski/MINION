import { ImportResolver } from './resolver.ts';
import type { Steps } from './slices.ts';
import { dirOf } from './text.ts';
import type { FileEntry, UseEntry } from './types.ts';
import { findsNamesByItself } from './uses.ts';

/** A file that uses something, and where in it. */
export interface Usage {
  path: string;
  lines: number[];
}

/** Files looked at for one name that others pass on. Files full of `export *` can point at each other. */
const MAX_STEPS = 300;
/** A name that this many files have says nothing about which one is meant. */
const MAX_DEFINERS = 3;

const keyOf = (path: string, name: string): string => `${path}\0${name}`;

/** Who uses what, for a whole project. Made of what each entry says about itself, once the files behind the imports are known. */
export class UsageIndex {
  readonly #files = new Map<string, FileEntry>();
  /** What can be imported by name. */
  readonly #names = new Map<string, Set<string>>();
  /** By file and name. */
  readonly #users = new Map<string, Usage[]>();
  /** Files that use something from a file, and files it uses. */
  readonly #near = new Map<string, Set<string>>();
  readonly #targets = new Map<string, string[][]>();
  readonly #homes = new Map<string, string | null>();

  private constructor() {}

  static *build(entries: readonly FileEntry[]): Steps<UsageIndex> {
    const index = new UsageIndex();
    const resolver = yield* ImportResolver.build(entries);
    /** Of the languages that find names without an import. */
    const definers = new Map<string, string[]>();
    for (const entry of entries) {
      yield;
      index.#files.set(entry.path, entry);
      index.#names.set(entry.path, new Set(entry.symbols.filter(({ container, kind }) => !container || kind !== 'method').map(({ name }) => name)));
      const targets: string[][] = [];
      for (const source of entry.imports) {
        targets.push(resolver.resolve(entry, source).filter(path => path !== entry.path));
        yield;
      }
      index.#targets.set(entry.path, targets);
      if (findsNamesByItself(entry.language)) {
        for (const { name } of entry.symbols) {
          const key = keyOf(entry.language ?? '', name);
          const paths = definers.get(key);
          if (!paths) definers.set(key, [entry.path]);
          else if (paths.at(-1) !== entry.path) paths.push(entry.path);
        }
      }
    }
    for (const entry of entries) {
      for (const use of entry.uses) {
        yield;
        index.#add(entry, use, definers);
      }
    }
    return index;
  }

  #add(entry: FileEntry, [name, from, ...lines]: UseEntry, definers: ReadonlyMap<string, string[]>): void {
    const targets = from === -1 ? this.#loose(entry, definers.get(keyOf(entry.language ?? '', name)) ?? []) : (this.#targets.get(entry.path)?.[from] ?? []);
    for (const target of targets) {
      const home = this.#homeOf(target, name) ?? target;
      if (home === entry.path) continue;
      this.#link(entry.path, home);
      if (lines.length === 0) continue;
      const key = keyOf(home, name);
      const users = this.#users.get(key);
      if (!users) this.#users.set(key, [{ path: entry.path, lines }]);
      // Under two names, or through two files.
      else if (users.at(-1)!.path === entry.path) users.at(-1)!.lines = [...new Set([...users.at(-1)!.lines, ...lines])].sort((a, b) => a - b);
      else users.push({ path: entry.path, lines });
    }
  }

  #link(a: string, b: string): void {
    for (const [from, to] of [[a, b], [b, a]] as const) {
      const near = this.#near.get(from);
      if (near) near.add(to);
      else this.#near.set(from, new Set([to]));
    }
  }

  /** In the same folder, imported in some way, or the only one there is. */
  #loose(entry: FileEntry, paths: readonly string[]): string[] {
    const others = paths.length > 200 ? [] : paths.filter(path => path !== entry.path);
    if (others.length <= 1) return others;
    const folders = new Set([dirOf(entry.path), ...(this.#targets.get(entry.path) ?? []).flat().map(dirOf)]);
    const near = others.filter(path => folders.has(dirOf(path)));
    return near.length <= MAX_DEFINERS ? near : [];
  }

  /** The file that a name really comes from, when `path` only passes it on. Null when it can't be found. */
  #homeOf(path: string, name: string): string | null {
    const key = keyOf(path, name);
    const before = this.#homes.get(key);
    if (before !== undefined) return before;
    const seen = new Set([path]);
    let home: string | null = null;
    for (const at of seen) {
      if (this.#names.get(at)?.has(name)) {
        home = at;
        break;
      }
      for (const [passed, from] of this.#files.get(at)?.uses ?? []) {
        if (from === -1 || (passed !== name && passed !== '*')) continue;
        for (const next of this.#targets.get(at)?.[from] ?? []) if (seen.size < MAX_STEPS) seen.add(next);
      }
    }
    this.#homes.set(key, home);
    return home;
  }

  /** In the order of the entries. */
  usersOf = (path: string, name: string): readonly Usage[] => this.#users.get(keyOf(path, name)) ?? [];

  /** Files that use something of this one or the other way round. */
  nearOf = (path: string): ReadonlySet<string> => this.#near.get(path) ?? NOTHING;
}

const NOTHING: ReadonlySet<string> = new Set();
