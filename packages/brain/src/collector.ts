import { cleanComment } from './comments.ts';
import { MAX_IMPORT, MAX_NAME, MAX_SIGNATURE, MAX_USE_LINES, MAX_VALUE, type IndexLimits } from './limits.ts';
import { oneLine } from './text.ts';
import type { HeadingEntry, SymbolEntry, SymbolKind, UseEntry } from './types.ts';

/** Names from broken code can be anything. A real one is a single word. */
const isName = (name: string): boolean => name.length <= MAX_NAME && /^[\p{L}\p{N}_$#~.:-]+$/u.test(name);

/** Where a symbol stands, and what its parser can say about it. Read only once the symbol is accepted. */
export interface Place {
  line: number;
  end: number;
  signature: string;
  about: string;
  /** Inside a function. */
  isLocal: boolean;
}

/** `function load(path: string): Config`, without what only opens the body. Empty when it is the name with a keyword or two. */
function cleanSignature(text: string, kind: SymbolKind): string {
  // The value of a constant can be a password, and the index reaches every agent and device.
  const shown = kind === 'const' ? oneLine(text.replace(/(["'`])(?:[^"'`\\]|\\.)+(?:\1|$)/g, '$1…$1'), MAX_VALUE) : oneLine(text, MAX_SIGNATURE);
  const line = shown.replace(/\s*(?:=>|[{:=;])$/, '');
  return /^[\w$#-]+(?: [\w$#-]+){0,2}$|^[\w$]+ = (["'`])…\1$/.test(line) ? '' : line;
}

/** Inside a function everything else is only a step of its work. */
const LOCAL = new Set<SymbolKind>(['function', 'method', 'class']);

/** Every parser writes through this, so no file can produce more than the limits allow. */
export class Collector {
  readonly symbols: SymbolEntry[] = [];
  readonly headings: HeadingEntry[] = [];
  partial = false;
  readonly #imports = new Map<string, number>();
  readonly #bound = new Map<string, { name: string; from: number }>();
  readonly #uses = new Map<string, UseEntry>();
  readonly #skipped = new Set<number>();
  readonly #once = new Set<string>();
  readonly #limits: IndexLimits;

  constructor(limits: IndexLimits) {
    this.#limits = limits;
  }

  get imports(): string[] {
    return [...this.#imports.keys()];
  }

  get uses(): UseEntry[] {
    return [...this.#uses.values()];
  }

  symbol(kind: SymbolKind, name: string, place: Place, container?: string | null): void {
    if (!isName(name) || (place.isLocal && !LOCAL.has(kind))) return;
    if (this.symbols.length >= this.#limits.maxSymbols) {
      this.partial = true;
      return;
    }
    // Can be `Map<K, V>`, or any text at all in `declare module "..."`.
    const owner = container && !isName(container) ? oneLine(container, MAX_NAME) : container;
    const { line, end } = place;
    const signature = cleanSignature(place.signature, kind);
    const about = cleanComment(place.about);
    this.symbols.push({ name, kind, line, ...(owner && { container: owner }), ...(end > line && { end }), ...(signature && { signature }), ...(about && { about }) });
  }

  /** For names that repeat, such as CSS classes. */
  symbolOnce(kind: SymbolKind, name: string, { line }: Pick<Place, 'line'>): void {
    const key = `${kind} ${name}`;
    if (this.#once.has(key)) return;
    this.#once.add(key);
    // Its rule says nothing that the name doesn't, and a stylesheet has hundreds of them.
    this.symbol(kind, name, { line, end: line, signature: '', about: '', isLocal: false });
  }

  heading(text: string, level: number, line: number): void {
    if (text === '') return;
    if (this.headings.length >= this.#limits.maxHeadings) this.partial = true;
    else this.headings.push({ text, level, line });
  }

  /** Its place in `imports`. -1 when it was not taken. */
  import(source: string): number {
    const known = this.#imports.get(source);
    if (known !== undefined) return known;
    if (source === '' || source.length > MAX_IMPORT || /[\p{Cc}]/u.test(source)) return -1;
    if (this.#imports.size >= this.#limits.maxImports) {
      this.partial = true;
      return -1;
    }
    this.#imports.set(source, this.#imports.size);
    return this.#imports.size - 1;
  }

  /** In this file `local` means `name` of that import, or with `*` all of it. */
  bind(local: string, name: string, from: number): void {
    if (from !== -1 && isName(local) && (name === '*' || isName(name))) this.#bound.set(local, { name, from });
  }

  binding = (local: string): { name: string; from: number } | undefined => this.#bound.get(local);

  get hasBindings(): boolean {
    return this.#bound.size > 0;
  }

  /** Lines of an import statement. It names everything once more, which says nothing about its use. */
  skipUses(line: number, end: number): void {
    for (let at = line; at <= Math.min(end, line + 500); at++) this.#skipped.add(at);
  }

  isSkipped = (line: number): boolean => this.#skipped.has(line);

  /** Without a line the file only passes the name on to others. */
  use(name: string, from: number, line?: number): void {
    if (from < -1 || (name !== '*' && !isName(name))) return;
    const key = `${from} ${name}`;
    const known = this.#uses.get(key);
    if (known) {
      if (line !== undefined && known.at(-1) !== line && known.length < MAX_USE_LINES + 2) known.push(line);
    } else if (this.#uses.size >= this.#limits.maxUses) this.partial = true;
    else this.#uses.set(key, line === undefined ? [name, from] : [name, from, line]);
  }
}
