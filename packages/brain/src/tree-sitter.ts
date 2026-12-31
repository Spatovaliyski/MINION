import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Language as Grammar, Node, Tree } from '@vscode/tree-sitter-wasm';
import { Collector } from './collector.ts';
import type { GrammarName } from './languages.ts';
import type { IndexLimits } from './limits.ts';
import { grammarRules, type Rules } from './symbol-rules.ts';
import type { SymbolEntry } from './types.ts';

/**
 * Runs inside parse-worker.ts and nowhere else. A parse of ordinary code can be interrupted,
 * but recovering from broken code can't: 290 kB of `a<` kept it busy for a second at a time.
 *
 * @vscode/tree-sitter-wasm brings its own runtime next to the grammars, so web-tree-sitter
 * isn't needed.
 */
const require = createRequire(import.meta.url);
const PACKAGE = '@vscode/tree-sitter-wasm';
const runtime = require(PACKAGE) as typeof import('@vscode/tree-sitter-wasm');

/**
 * The parser reports progress every few hundred steps. In this repository's own code that is
 * about 0.009 reports per character and never more than 0.014. Text made to be ambiguous needs
 * far more, and memory grows with it: 480,000 characters of `a<b,` reached the 2 GB that wasm
 * can have and crashed the runtime. Counted in reports and not in time, so that a file gives
 * the same result on a busy computer.
 */
const maxReports = (length: number): number => 500 + length * 0.04;
/** Deeper nesting of classes and namespaces isn't written by people. */
const MAX_DEPTH = 40;

export interface Outline {
  symbols: SymbolEntry[];
  imports: string[];
  partial: boolean;
}

const grammars = new Map<GrammarName, Promise<Grammar>>();
const load = (name: GrammarName): Promise<Grammar> => {
  let grammar = grammars.get(name);
  if (!grammar) {
    grammar = runtime.Parser.init().then(async () => runtime.Language.load(await readFile(require.resolve(`${PACKAGE}/wasm/tree-sitter-${name}.wasm`))));
    grammars.set(name, grammar);
  }
  return grammar;
};

/** Null when the text needs too much work. Throws when the grammar or the runtime fails. */
export async function readOutline(name: GrammarName, text: string, limits: IndexLimits): Promise<Outline | null> {
  const grammar = await load(name);
  const parser = new runtime.Parser().setLanguage(grammar);
  let reports = 0;
  const limit = maxReports(text.length);
  // The typings say void, but true is what stops it.
  const tree = parser.parse(text, null, { progressCallback: (() => ++reports > limit) as () => void });
  try {
    if (!tree) return null;
    const out = new Collector(limits);
    walk(tree, text, grammarRules[name], out);
    if (name === 'typescript' || name === 'tsx' || name === 'javascript') readLateImports(text, out);
    return { symbols: out.symbols, imports: out.imports, partial: out.partial };
  } finally {
    tree?.delete();
    parser.delete();
  }
}

/** `import('./page')` and `require('./x')` sit inside expressions, which the outline skips. */
function readLateImports(text: string, out: Collector): void {
  for (const [, source] of text.matchAll(/\b(?:import|require)\(\s{0,20}["'`]([^"'`\n$]{1,250})["'`]/g)) out.import(source!);
}

/**
 * Visits only the outer structure: files, namespaces and classes, but no function bodies.
 * A cursor and an explicit stack instead of recursion, so deep nesting can't overflow.
 */
function walk(tree: Tree, text: string, rules: Rules, out: Collector): void {
  const cursor = tree.walk();
  const containers: (string | null)[] = [];
  try {
    if (!cursor.gotoFirstChild()) return;
    containers.push(null);
    for (;;) {
      const rule = rules[cursor.nodeType];
      if (rule) {
        const container = containers.at(-1) ?? null;
        const inside = rule === 'enter' ? container : rule(new Reader(cursor.currentNode, text), out, container);
        if (inside !== undefined && containers.length < MAX_DEPTH && cursor.gotoFirstChild()) {
          containers.push(inside);
          continue;
        }
      }
      while (!cursor.gotoNextSibling()) {
        containers.pop();
        if (containers.length === 0 || !cursor.gotoParent()) return;
      }
    }
  } finally {
    cursor.delete();
  }
}

/** What the rules may ask of a node. */
export class Reader {
  readonly node: Node;
  readonly #source: string;

  constructor(node: Node, source: string) {
    this.node = node;
    this.#source = source;
  }

  get line(): number {
    return this.node.startPosition.row + 1;
  }

  text(max = 300): string {
    return this.#source.slice(this.node.startIndex, Math.min(this.node.endIndex, this.node.startIndex + max));
  }

  field(name: string): Reader | null {
    const child = this.node.childForFieldName(name);
    return child && new Reader(child, this.#source);
  }

  /** Text of a field, or '' without it. */
  name(field = 'name'): string {
    return this.field(field)?.text() ?? '';
  }

  child(index: number): Reader | null {
    const child = this.node.namedChild(index);
    return child && new Reader(child, this.#source);
  }

  get type(): string {
    return this.node.type;
  }
}
