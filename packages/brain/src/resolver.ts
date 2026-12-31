import { runNow, type Steps } from './slices.ts';
import { baseOf, dirOf, joinPath } from './text.ts';
import type { FileEntry } from './types.ts';

const SCRIPT_ENDINGS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.vue', '.svelte', '.json', '.css', '.scss'];
/** A name that fits more files than this says nothing about which one is meant. */
const MAX_CANDIDATES = 20;

/**
 * Finds the repository files behind the imports of a file. A best effort without compilers or
 * installed packages: an import that isn't found is treated as external, never guessed.
 */
export class ImportResolver {
  readonly #files = new Map<string, FileEntry>();
  readonly #folders = new Map<string, string[]>();
  readonly #byName = new Map<string, string[]>();
  readonly #packages = new Map<string, { dir: string; main: string | null }>();
  readonly #crates = new Map<string, string>();
  readonly #goModules: { name: string; dir: string }[] = [];
  readonly #aliases = new Map<string, [string, string][]>();
  readonly #godotRoots = new Set<string>();
  readonly #namespaces = new Map<string, string[]>();

  private constructor() {}

  static *build(entries: readonly FileEntry[]): Steps<ImportResolver> {
    const resolver = new ImportResolver();
    for (const entry of entries) {
      resolver.#add(entry);
      yield;
    }
    // Longest first, so a nested module wins over the one around it.
    resolver.#goModules.sort((a, b) => b.name.length - a.name.length);
    return resolver;
  }

  static from = (entries: readonly FileEntry[]): ImportResolver => runNow(ImportResolver.build(entries));

  #add(entry: FileEntry): void {
    const { path, manifest } = entry;
    const dir = dirOf(path);
    this.#files.set(path, entry);
    push(this.#folders, dir, path);
    push(this.#byName, baseOf(path), path);
    if (entry.language === 'csharp') {
      for (const { kind, name, container } of entry.symbols) if (kind === 'namespace') push(this.#namespaces, container ? `${container}.${name}` : name, path);
    }
    if (!manifest) return;
    if (manifest.kind === 'npm' && manifest.name && !this.#packages.has(manifest.name)) this.#packages.set(manifest.name, { dir, main: manifest.main ?? null });
    if (manifest.kind === 'cargo' && manifest.name) this.#crates.set(manifest.name.replaceAll('-', '_'), dir);
    if (manifest.kind === 'go' && manifest.name) this.#goModules.push({ name: manifest.name, dir });
    if (manifest.kind === 'godot') this.#godotRoots.add(dir);
    // TypeScript takes the alias with the longest text before the star, wherever it stands in the file.
    if (manifest.aliases) this.#aliases.set(dir, [...(this.#aliases.get(dir) ?? []), ...manifest.aliases].sort((a, b) => exactness(b[0]) - exactness(a[0])));
  }

  /** Repository files this file imports, without itself. */
  *importsOf(entry: FileEntry): Steps<string[]> {
    const found = new Set<string>();
    for (const source of entry.imports) {
      yield;
      for (const path of this.resolve(entry, source)) found.add(path);
    }
    found.delete(entry.path);
    return [...found];
  }

  resolve(from: FileEntry, source: string): string[] {
    const dir = dirOf(from.path);
    switch (from.language) {
      case 'typescript':
      case 'javascript':
      case 'vue':
      case 'svelte':
        return one(this.#script(dir, source));
      case 'css':
      case 'scss':
        return one(this.#style(dir, source));
      case 'python':
        return one(this.#python(dir, source));
      case 'go':
        return one(this.#go(source));
      case 'rust':
        return one(this.#rust(from.path, source));
      case 'java':
      case 'kotlin':
      case 'scala':
        return one(this.#unique(`${source.replaceAll('.', '/')}.java`) ?? this.#unique(`${source.replaceAll('.', '/')}.kt`));
      case 'csharp':
        return this.#csharp(source);
      case 'gdscript':
        return one(this.#godot(dir, source));
      default:
        return one(this.#near(dir, source) ?? this.#unique(source));
    }
  }

  #has(path: string | null): string | null {
    return path !== null && this.#files.has(path) ? path : null;
  }

  #near(dir: string, source: string): string | null {
    return this.#has(joinPath(dir, source));
  }

  /** The only file whose path ends like this. */
  #unique(ending: string): string | null {
    const clean = joinPath('', ending.replace(/^(?:\.\.?\/)+/, ''));
    if (!clean) return null;
    const candidates = this.#byName.get(baseOf(clean)) ?? [];
    if (candidates.length > MAX_CANDIDATES) return null;
    const fits = candidates.filter(path => path === clean || path.endsWith(`/${clean}`));
    return fits.length === 1 ? fits[0]! : null;
  }

  #scriptFile(path: string | null): string | null {
    if (path === null) return null;
    if (path !== '' && this.#files.has(path)) return path;
    // `./a.js` in the source is `a.ts` in the repository.
    const source = path.replace(/\.([mc]?)js(x?)$/, '.$1ts$2');
    if (source !== path && this.#files.has(source)) return source;
    if (path.endsWith('.js') && this.#files.has(`${path.slice(0, -3)}.tsx`)) return `${path.slice(0, -3)}.tsx`;
    for (const ending of SCRIPT_ENDINGS) if (path !== '' && this.#files.has(path + ending)) return path + ending;
    const index = path === '' ? 'index' : `${path}/index`;
    for (const ending of SCRIPT_ENDINGS) if (this.#files.has(index + ending)) return index + ending;
    return null;
  }

  #script(dir: string, written: string): string | null {
    const source = written.split('?', 1)[0]!;
    if (source.startsWith('.')) return this.#scriptFile(joinPath(dir, source));
    if (source.startsWith('/')) return null;
    for (let at = dir; ; at = dirOf(at)) {
      for (const [pattern, target] of this.#aliases.get(at) ?? []) {
        const rest = matchAlias(pattern, source);
        const found = rest === null ? null : this.#scriptFile(joinPath(at, target.replace('*', () => rest)));
        if (found) return found;
      }
      if (at === '') break;
    }
    const parts = source.split('/');
    const name = parts.splice(0, source.startsWith('@') ? 2 : 1).join('/');
    const home = this.#packages.get(name);
    if (!home) return null;
    const inside = (path: string): string | null => this.#scriptFile(joinPath(home.dir, path));
    if (parts.length > 0) return inside(parts.join('/')) ?? inside(`src/${parts.join('/')}`);
    // `main` often names a build result that isn't in Git.
    return (home.main ? inside(home.main) : null) ?? inside('src/index') ?? inside('src') ?? inside('index');
  }

  #style(dir: string, source: string): string | null {
    const path = joinPath(dir, source.replace(/^~/, ''));
    if (path === null) return null;
    const partial = joinPath(dirOf(path), `_${baseOf(path)}`)!;
    for (const base of [path, partial]) for (const ending of ['', '.scss', '.css', '.less']) if (this.#files.has(base + ending)) return base + ending;
    return this.#has(`${path}/_index.scss`) ?? this.#script(dir, source);
  }

  #python(dir: string, source: string): string | null {
    const dots = /^\.*/.exec(source)![0].length;
    const parts = source.slice(dots).split('.').filter(part => part !== '');
    // The last part can be a name inside the module.
    for (const names of [parts, parts.slice(0, -1)]) {
      const path = names.join('/');
      if (dots > 0) {
        const base = joinPath(dir, '../'.repeat(Math.min(dots - 1, 50)));
        const found = base === null ? null : this.#pythonFile(joinPath(base, path));
        if (found) return found;
      } else if (path !== '') {
        // The folder that Python searches isn't known; it is one of those above the file, or src.
        // A package is never that folder: `import logging` next to pkg/logging.py means the standard library.
        for (let at = dir; ; at = dirOf(at)) {
          const isPackage = at !== '' && this.#files.has(`${at}/__init__.py`);
          const found = isPackage ? null : (this.#pythonFile(joinPath(at, path)) ?? this.#pythonFile(joinPath(at, `src/${path}`)));
          if (found) return found;
          if (at === '') break;
        }
      }
    }
    return null;
  }

  #pythonFile(path: string | null): string | null {
    if (path === null) return null;
    return this.#has(`${path}.py`) ?? this.#has(joinPath(path, '__init__.py'));
  }

  #go(source: string): string | null {
    const module = this.#goModules.find(({ name }) => source === name || source.startsWith(`${name}/`));
    const dir = module && joinPath(module.dir, source.slice(module.name.length));
    if (dir == null) return null;
    // A Go import names a folder.
    const files = (this.#folders.get(dir) ?? []).filter(path => path.endsWith('.go'));
    return files.find(path => !path.endsWith('_test.go')) ?? null;
  }

  #rust(path: string, source: string): string | null {
    const dir = dirOf(path);
    const stem = baseOf(path).replace(/\.rs$/, '');
    // Submodules of a.rs live in a/, those of mod.rs, lib.rs and main.rs next to it.
    const own = ['mod', 'lib', 'main'].includes(stem) ? dir : joinPath(dir, stem)!;
    if (source.startsWith('mod ')) return this.#rustModule(own, [source.slice(4)]);
    const parts = source.split('::').filter(part => part !== '');
    const first = parts.shift();
    if (first === undefined) return null;
    if (first === 'self') return this.#rustModule(own, parts);
    if (first === 'super') {
      let base = dirOf(own);
      while (parts[0] === 'super') {
        parts.shift();
        base = dirOf(base);
      }
      return this.#rustModule(base, parts);
    }
    if (first === 'crate') {
      for (let at = dir; ; at = dirOf(at)) {
        if (this.#files.has(joinPath(at, 'lib.rs')!) || this.#files.has(joinPath(at, 'main.rs')!)) return this.#rustModule(at, parts);
        if (at === '') return null;
      }
    }
    const crate = this.#crates.get(first);
    if (crate !== undefined) return this.#rustModule(joinPath(crate, 'src')!, parts);
    return this.#rustModule(own, [first, ...parts], false);
  }

  /** The deepest file on the way: `a::b::Name` is in a/b.rs, a/b/mod.rs or a.rs. `orRoot`: otherwise the file of `base` itself. */
  #rustModule(base: string, parts: string[], orRoot = true): string | null {
    for (let count = Math.min(parts.length, 20); count > 0; count--) {
      const path = joinPath(base, parts.slice(0, count).join('/'))!;
      const found = this.#has(`${path}.rs`) ?? this.#has(`${path}/mod.rs`);
      if (found) return found;
    }
    if (!orRoot) return null;
    return this.#has(joinPath(base, 'lib.rs')) ?? this.#has(joinPath(base, 'main.rs')) ?? this.#has(joinPath(base, 'mod.rs')) ?? this.#has(`${base}.rs`);
  }

  /** `using` names a namespace, which can lie in several folders. One file stands for each. */
  #csharp(source: string): string[] {
    const files = this.#namespaces.get(source);
    if (!files || files.length > 500) return [];
    const byFolder = new Map<string, string>();
    for (const path of files) if (!byFolder.has(dirOf(path))) byFolder.set(dirOf(path), path);
    return byFolder.size > MAX_CANDIDATES ? [] : [...byFolder.values()];
  }

  #godot(dir: string, source: string): string | null {
    if (!source.startsWith('res://')) return this.#near(dir, source);
    for (let at = dir; ; at = dirOf(at)) {
      if (at === '' || this.#godotRoots.has(at)) return this.#has(joinPath(at, source.slice(6)));
    }
  }
}

const one = (path: string | null): string[] => (path === null ? [] : [path]);

function push<K>(map: Map<K, string[]>, key: K, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const exactness = (pattern: string): number => (pattern.includes('*') ? pattern.indexOf('*') : 1000);

function matchAlias(pattern: string, source: string): string | null {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === source ? '' : null;
  const end = pattern.slice(star + 1);
  if (source.length < pattern.length - 1 || !source.startsWith(pattern.slice(0, star)) || !source.endsWith(end)) return null;
  return source.slice(star, source.length - end.length);
}
