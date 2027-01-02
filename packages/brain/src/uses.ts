import type { Collector } from './collector.ts';
import { MAX_LOOSE_USES } from './limits.ts';

const C_COMMENTS = String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`;
const HASH_COMMENTS = String.raw`#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)`;
// Limited, because a quote that is never closed would make each one after it read the whole line again.
const DOUBLE = String.raw`"(?:[^"\\\n]|\\[^\n]){0,300}"`;
const SINGLE = String.raw`'(?:[^'\\\n]|\\[^\n]){0,300}'`;
const NAME = String.raw`[A-Za-z_$][\w$]*`;

const pattern = (...skipped: string[]): RegExp => new RegExp(`${skipped.join('|')}|(${NAME})`, 'g');
const C_LIKE = pattern(C_COMMENTS, DOUBLE, SINGLE);
const HASH_LIKE = pattern(HASH_COMMENTS, DOUBLE, SINGLE);
// A lifetime such as `'a` opens no text.
const RUST = pattern(C_COMMENTS, DOUBLE);
const HASH_LANGUAGES = new Set(['python', 'gdscript', 'ruby', 'shell', 'powershell', 'elixir', 'julia']);

/** They see the names of their folder, namespace or project without importing them. By language, or by its grammar. */
const LOOSE = new Set(['c-sharp', 'csharp', 'cpp', 'go', 'java', 'kotlin', 'scala', 'swift', 'gdscript']);
export const findsNamesByItself = (language: string | null): boolean => language !== null && LOOSE.has(language);
const KEYWORDS = new Set('if for while switch return sizeof catch func function match elif and or not in defer go select typeof nameof super self this new'.split(' '));

/**
 * Notes where the names of other files are used. It reads words and not the syntax tree, because
 * asking the parser for every word of a project takes longer than parsing it. So a local variable
 * with the name of an import counts too. Comments and plain strings don't.
 */
export function readUses(text: string, language: string, out: Collector): void {
  const isLoose = LOOSE.has(language);
  if (!isLoose && !out.hasBindings) return;
  const own = new Set(isLoose ? out.symbols.map(({ name }) => name) : []);
  const words = HASH_LANGUAGES.has(language) ? HASH_LIKE : language === 'rust' ? RUST : C_LIKE;
  const loose = new Set<string>();
  let line = 1;
  let lineEnd = text.indexOf('\n');
  const lineAt = (index: number): number => {
    while (lineEnd !== -1 && lineEnd < index) {
      line++;
      lineEnd = text.indexOf('\n', lineEnd + 1);
    }
    return line;
  };
  for (const { 1: name, index } of text.matchAll(words)) {
    if (!name) continue;
    const bound = out.binding(name);
    if (bound) {
      if (isMember(text, index) || isKey(text, index, name.length)) continue;
      const used = bound.name === '*' ? memberAfter(text, index + name.length) : bound.name;
      if (used && !out.isSkipped(lineAt(index))) out.use(used, bound.from, lineAt(index));
    } else if (isLoose && !own.has(name) && !KEYWORDS.has(name) && (/^[A-Z]/.test(name) || text[index + name.length] === '(')) {
      if (!loose.has(name) && loose.size >= MAX_LOOSE_USES) continue;
      loose.add(name);
      out.use(name, -1, lineAt(index));
    }
  }
}

/** `a.name`, but not `...name`. */
const isMember = (text: string, index: number): boolean => text[index - 1] === '.' && text[index - 2] !== '.';

/** `{ name: 1 }` and `(name: string)` give something else this name. */
function isKey(text: string, index: number, length: number): boolean {
  if (!/^\??\s{0,5}:(?!:)/.test(text.slice(index + length, index + length + 8))) return false;
  return /[{,(]\s*$/.test(text.slice(Math.max(0, index - 60), index));
}

const memberAfter = (text: string, index: number): string | null => /^(?:\.|::)([A-Za-z_$][\w$]{0,119})/.exec(text.slice(index, index + 122))?.[1] ?? null;
