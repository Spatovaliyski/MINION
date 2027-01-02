import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Language as Grammar, Node, Tree } from '@vscode/tree-sitter-wasm';
import { Collector, type Place } from './collector.ts';
import type { GrammarName } from './languages.ts';
import type { IndexLimits } from './limits.ts';
import { grammarRules, type Rules } from './symbol-rules.ts';
import { commentAbove } from './comments.ts';
import type { SymbolEntry, UseEntry } from './types.ts';
import { readUses } from './uses.ts';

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
/** Deeper nesting of classes, functions and the statements around them isn't written by people. */
const MAX_DEPTH = 40;

export interface Outline {
  symbols: SymbolEntry[];
  imports: string[];
  uses: UseEntry[];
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
    readUses(text, name, out);
    return { symbols: out.symbols, imports: out.imports, uses: out.uses, partial: out.partial };
  } finally {
    tree?.delete();
    parser.delete();
  }
}

/** `import('./page')` and `require('./x')` sit inside expressions, which the outline skips. */
function readLateImports(text: string, out: Collector): void {
  for (const [, source] of text.matchAll(/\b(?:import|require)\(\s{0,20}["'`]([^"'`\n$]{1,250})["'`]/g)) out.import(source!);
}

/** From here on only functions and classes are recorded: nobody looks for a variable of a function. */
const FUNCTIONS = new Set(
  ('function_declaration generator_function_declaration method_definition arrow_function function_expression generator_function function_definition ' +
    'method_declaration local_function_statement func_literal function_item').split(' '),
);

/**
 * Visits files, namespaces, classes, functions, and the objects and statements that can hold more
 * of them. Everything else is skipped, above all expressions.
 * A cursor and an explicit stack instead of recursion, so deep nesting can't overflow.
 */
function walk(tree: Tree, text: string, rules: Rules, out: Collector): void {
  const cursor = tree.walk();
  const containers: { name: string | null; isLocal: boolean }[] = [];
  try {
    if (!cursor.gotoFirstChild()) return;
    containers.push({ name: null, isLocal: false });
    for (;;) {
      const type = cursor.nodeType;
      const rule = rules[type];
      if (rule) {
        const { name, isLocal } = containers.at(-1)!;
        const inside = rule === 'enter' ? name : rule(new Reader(cursor.currentNode, text, isLocal), out, name);
        if (inside !== undefined && containers.length < MAX_DEPTH && cursor.gotoFirstChild()) {
          containers.push({ name: inside, isLocal: isLocal || FUNCTIONS.has(type) });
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
export class Reader implements Place {
  readonly node: Node;
  /** Inside a function. */
  readonly isLocal: boolean;
  readonly #source: string;

  constructor(node: Node, source: string, isLocal = false) {
    this.node = node;
    this.#source = source;
    this.isLocal = isLocal;
  }

  get line(): number {
    return this.node.startPosition.row + 1;
  }

  get end(): number {
    // A node that takes its line break along ends at the start of the next line.
    const { row, column } = this.node.endPosition;
    return Math.max(this.line, column === 0 ? row : row + 1);
  }

  /** Up to its body. */
  get signature(): string {
    const body = this.field('body') ?? this.field('value')?.field('body');
    const text = this.text(600);
    return body ? text.slice(0, body.node.startIndex - this.node.startIndex) : text;
  }

  get about(): string {
    const body = this.field('body')?.child(0)?.text(400) ?? '';
    return /^[rR]?("""|''')/.test(body) ? body : commentAbove(this.#source, this.node.startIndex);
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
