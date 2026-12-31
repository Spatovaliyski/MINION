import { MAX_IMPORT, MAX_NAME, type IndexLimits } from './limits.ts';
import { oneLine } from './text.ts';
import type { HeadingEntry, SymbolEntry, SymbolKind } from './types.ts';

/** Names from broken code can be anything. A real one is a single word. */
const isName = (name: string): boolean => name.length <= MAX_NAME && /^[\p{L}\p{N}_$#~.:-]+$/u.test(name);

/** Every parser writes through this, so no file can produce more than the limits allow. */
export class Collector {
  readonly symbols: SymbolEntry[] = [];
  readonly headings: HeadingEntry[] = [];
  partial = false;
  readonly #imports = new Set<string>();
  readonly #once = new Set<string>();
  readonly #limits: IndexLimits;

  constructor(limits: IndexLimits) {
    this.#limits = limits;
  }

  get imports(): string[] {
    return [...this.#imports];
  }

  symbol(kind: SymbolKind, name: string, line: number, container?: string | null): void {
    if (!isName(name)) return;
    if (this.symbols.length >= this.#limits.maxSymbols) {
      this.partial = true;
      return;
    }
    // Can be `Map<K, V>`, or any text at all in `declare module "..."`.
    const owner = container && !isName(container) ? oneLine(container, MAX_NAME) : container;
    this.symbols.push({ name, kind, line, ...(owner ? { container: owner } : {}) });
  }

  /** For names that repeat, such as CSS classes. */
  symbolOnce(kind: SymbolKind, name: string, line: number): void {
    const key = `${kind} ${name}`;
    if (this.#once.has(key)) return;
    this.#once.add(key);
    this.symbol(kind, name, line);
  }

  heading(text: string, level: number, line: number): void {
    if (text === '') return;
    if (this.headings.length >= this.#limits.maxHeadings) this.partial = true;
    else this.headings.push({ text, level, line });
  }

  import(source: string): void {
    if (source === '' || source.length > MAX_IMPORT || /[\p{Cc}]/u.test(source)) return;
    if (this.#imports.size >= this.#limits.maxImports) this.partial = true;
    else this.#imports.add(source);
  }
}
