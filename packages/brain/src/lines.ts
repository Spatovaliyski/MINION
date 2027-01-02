import type { Collector, Place } from './collector.ts';
import { commentLinesAbove } from './comments.ts';
import { MAX_LINE } from './limits.ts';
import type { Steps } from './slices.ts';
import type { SymbolKind } from './types.ts';

/** Words that announce a name in the languages without a grammar here. */
const announces = new Map<string, SymbolKind>(
  (
    [
      ['func function def fun fn sub defp', 'function'],
      ['class class_name object module defmodule mixin actor', 'class'],
      ['interface protocol', 'interface'],
      ['struct union', 'struct'],
      ['enum', 'enum'],
      ['trait extension', 'trait'],
      ['type typedef typealias table view', 'type'],
      ['namespace package', 'namespace'],
      ['signal event', 'signal'],
      ['const', 'const'],
      ['macro', 'macro'],
    ] as [string, SymbolKind][]
  ).flatMap(([words, kind]) => words.split(' ').map(word => [word, kind] as const)),
);

const modifiers = new Set(
  ('export default public private protected internal static abstract final open override async suspend inline pub local data sealed ' +
    'partial readonly virtual extern unsafe declare create or replace temporary global if not exists @export @onready @tool').split(' '),
);

const isScss = (language: string): boolean => language === 'scss';

/**
 * A rough reading for languages without a grammar, and for files a grammar can't handle: the
 * words at the start of a line. It can be fooled by multi-line strings. Each line is read once
 * from left to right, so no input makes it slow.
 */
export function* readLines(lines: readonly string[], language: string, out: Collector): Steps<void> {
  for (let i = 0; i < lines.length; i++) {
    if (i % 20 === 0) yield;
    const line = lines[i]!;
    if (line.length > MAX_LINE) continue;
    const text = line.trim();
    if (text === '' || /^(?:\/\/|\/\*|\*|--|;|# |#$|"""|''')/.test(text)) continue;
    readImports(text, out);
    if (isScss(language)) readScss(text, i + 1, out);
    else readDeclaration(text, placeOf(lines, i), out);
  }
}

/** Its parts are worked out only when asked for, because most lines announce nothing. */
const placeOf = (lines: readonly string[], index: number): Place => ({
  line: index + 1,
  get end() {
    return blockEnd(lines, index) + 1;
  },
  signature: lines[index]!,
  get about() {
    return commentLinesAbove(lines.slice(Math.max(0, index - 40), index));
  },
  isLocal: false,
});

/** Longer blocks are cut anyway before somebody reads them. */
const MAX_BLOCK = 2000;
const indentOf = (line: string): number => /^\s*/.exec(line.slice(0, 200))![0].length;

/**
 * The index of the last line of what begins at `start`, judged by indentation: a parser isn't at
 * hand for every language, nor for a file that has changed since it was read.
 */
export function blockEnd(lines: readonly string[], start: number): number {
  const indent = indentOf(lines[start]!);
  let last = start;
  for (let i = start + 1; i < lines.length && i <= start + MAX_BLOCK; i++) {
    const line = lines[i]!;
    const text = line.trim();
    if (text === '') continue;
    const depth = indentOf(line);
    if (depth > indent) {
      last = i;
      continue;
    }
    // `{` on a line of its own, `}`, `): Result => {`, `} else {`, `end`.
    if (depth < indent || !/^(?:[{})\]]|end\b)/.test(text)) break;
    last = i;
    if (!/(?:[{([,:]|=>)$/.test(text)) break;
  }
  return last;
}

function readDeclaration(text: string, place: Place, out: Collector): void {
  const word = /@?[\p{L}_$][\p{L}\p{N}_$]*/uy;
  let kind: SymbolKind | null = null;
  let at = 0;
  for (let count = 0; count < 10; count++) {
    word.lastIndex = at;
    const found = word.exec(text)?.[0];
    if (!found) return;
    const start = at;
    at += found.length;
    const announced = announces.get(found.toLowerCase());
    // `enum class Color` and `create table if not exists users`, but also `func event(x)`.
    const isBeforeName = (announced || modifiers.has(found.toLowerCase())) && /^[ \t]+[\p{L}_`"]/u.test(text.slice(at, at + 20));
    if (kind && !isBeforeName) {
      // `function Inventory.add`, `def valid?`
      const name = /^[\p{L}\p{N}_$.:?!-]+/u.exec(text.slice(start, start + 200))![0];
      out.symbol(kind, name.replace(/[.:?!-]+$/, ''), place);
      return;
    }
    if (!kind && /^\(\)\s*\{/.test(text.slice(at, at + 20))) {
      out.symbol('function', found, place);
      return;
    }
    if (!isBeforeName) return;
    kind ??= announced ?? null;
    while (' \t`"'.includes(text[at]!)) at++;
  }
}

function readScss(text: string, line: number, out: Collector): void {
  const named = /^@(mixin|function|keyframes)\s+([\w-]+)/.exec(text);
  if (named) {
    out.symbolOnce(named[1] === 'keyframes' ? 'keyframes' : 'function', named[2]!, { line });
    return;
  }
  const variable = /^(\$[\w-]+|--[\w-]+)\s*:/.exec(text);
  if (variable) out.symbolOnce('const', variable[1]!, { line });
  else if (/^[.#&]/.test(text) && /[{,]$/.test(text)) for (const [, name] of text.matchAll(/[.#]([A-Za-z_][\w-]*)/g)) out.symbolOnce('selector', name!, { line });
}

function readImports(text: string, out: Collector): void {
  if (/^(?:import|export|@import|@use|@forward|require|include|source|\.|#include|use|from|extends)\b|^(?:\.|#include)\s/.test(text)) {
    const quoted = /["'<]([^"'<>]{1,250})["'>]/.exec(text)?.[1];
    if (quoted) out.import(quoted);
  }
  for (const [, path] of text.matchAll(/\b(?:preload|load|import|require)\(\s{0,5}["']([^"']{1,250})["']/g)) out.import(path!);
}
