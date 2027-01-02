import { baseOf, compare, dirOf, splitWords } from './text.ts';
import type { FileEntry, HeadingEntry, SymbolEntry } from './types.ts';

/**
 * Words that say nothing about code. Kept when a query has no others. Short on purpose:
 * bm25 already gives common words little weight.
 */
export const STOP_WORDS = new Set(
  ('a an and are as at be been but by can could do does for from has have how i if in into is it its me my no not of on or our should ' +
    'so some than that the their them then there these they this to was we were what when where which who why will with would you your').split(' '),
);

/** Columns of one row in `brain_fts`. */
export interface SearchRow {
  path: string;
  symbols: string;
  headings: string;
}

/**
 * The unicode61 tokenizer sees `loadUserConfig` as one word, so names are stored whole and
 * split. The real path is therefore not the value of the `path` column: keep the row id.
 */
export function searchRow(entry: FileEntry): SearchRow {
  const symbols = new Set<string>();
  for (const { name, container } of entry.symbols) {
    symbols.add(name);
    if (container) symbols.add(container);
  }
  return {
    path: withParts(entry.path),
    symbols: [...symbols].map(withParts).join('\n'),
    headings: [
      ...entry.headings.map(heading => heading.text),
      ...(entry.skill ? [entry.skill.name, entry.skill.description] : []),
      ...(entry.intro ? [entry.intro] : []),
    ].join('\n'),
  };
}

const withParts = (name: string): string => {
  const parts = splitWords(name).join(' ');
  return parts === name ? name : `${name} ${parts}`;
};

export interface SearchQuery {
  /** Lower case, without repeats. */
  terms: string[];
  /** For `MATCH ?`. */
  match: string;
}

const MAX_QUERY = 4000;
const MAX_TERMS = 24;

/**
 * Only letters and digits get through, each word in quotes. FTS5 then has nothing to read as
 * an operator, a column name or a syntax error, whatever a person or an agent typed.
 * Null when no word is left: there is nothing to search for.
 */
export function buildQuery(text: string, maxTerms = MAX_TERMS): SearchQuery | null {
  const all = queryTerms(text);
  const terms = all.slice(0, maxTerms);
  if (terms.length === 0) return null;
  // Any word may match, and ranking puts files with more of them first. The star finds
  // `scheduler` for `schedul`; after one or two letters it would find everything.
  return { terms, match: terms.map(term => (term.length > 2 ? `"${term}"*` : `"${term}"`)).join(' OR ') };
}

/** The words of a text in order of appearance, whole names before their parts. */
export function queryTerms(text: string): string[] {
  const terms = new Set<string>();
  const stopped = new Set<string>();
  for (const [word] of text.slice(0, MAX_QUERY).normalize('NFC').matchAll(/[\p{L}\p{N}]+/gu)) {
    for (const part of [word, ...splitWords(word)]) {
      const term = part.toLowerCase();
      if (term.length > 60) continue;
      (STOP_WORDS.has(term) || (term.length === 1 && term < '\u0250') ? stopped : terms).add(term);
    }
  }
  return [...(terms.size > 0 ? terms : stopped)];
}

/**
 * bm25 per column: project_id, path, symbols, headings. Take a few hundred rows with it
 * (SEARCH_CANDIDATES) and let `rankHits` order them, because bm25 knows nothing about names.
 */
export const BM25 = 'bm25(brain_fts, 0.0, 4.0, 6.0, 2.0)';
export const SEARCH_CANDIDATES = 200;

export interface SearchHit {
  entry: FileEntry;
  /** From BM25: negative, lower is better. */
  bm25: number;
}

export interface RankedHit {
  path: string;
  /** Higher is better. Only comparable within one search. */
  score: number;
  /** Those that match, best first. */
  symbols: SymbolEntry[];
  headings: HeadingEntry[];
}

const MAX_SHOWN = 5;

/** How well a name fits: 1 for the same word, less for a part or a beginning of one. */
function nameScore(name: string, terms: readonly string[]): number {
  const whole = name.toLowerCase();
  if (terms.includes(whole)) return 1;
  // Splitting is slow, and a search can bring 200 files with 2000 names each.
  if (!terms.some(term => whole.includes(term))) return 0;
  const parts = splitWords(name).map(part => part.toLowerCase());
  if (parts.length === 0) return 0;
  let hits = 0;
  for (const part of parts) if (terms.some(term => part === term || (term.length > 2 && part.startsWith(term)))) hits++;
  return (hits / parts.length) * 0.8;
}

export function rankHits(query: SearchQuery, hits: readonly SearchHit[], limit = 20): RankedHit[] {
  const best = Math.min(-1e-9, ...hits.map(hit => hit.bm25));
  const wantsTests = query.terms.some(term => term === 'test' || term === 'tests' || term === 'spec');
  return hits
    .map(({ entry, bm25 }) => {
      const rate = <T>(items: readonly T[], text: (item: T) => string): { item: T; score: number }[] => {
        const rated = items.map(item => ({ item, score: nameScore(text(item), query.terms) })).filter(({ score }) => score > 0);
        // Stable, so equally good ones stay in file order.
        return rated.sort((a, b) => b.score - a.score).slice(0, MAX_SHOWN);
      };
      const symbols = rate(entry.symbols, symbol => symbol.name);
      const headings = rate(entry.headings, heading => heading.text);
      const words = new Set([...splitWords(entry.path), ...symbols.flatMap(({ item }) => splitWords(item.name)), ...headings.flatMap(({ item }) => splitWords(item.text))].map(word => word.toLowerCase()));
      const covered = query.terms.filter(term => words.has(term) || (term.length > 2 && [...words].some(word => word.startsWith(term)))).length;
      const stem = baseOf(entry.path).replace(/\..*$/, '');
      const isTest = /(?:^|\/)(?:__tests__|tests?|e2e)\/|[._](?:test|spec)\./.test(entry.path);
      const score =
        bm25 / best +
        covered / query.terms.length +
        (symbols[0]?.score ?? 0) +
        nameScore(stem, query.terms) * 0.8 +
        nameScore(baseOf(dirOf(entry.path)), query.terms) * 0.3 -
        (isTest && !wantsTests ? 0.6 : 0);
      return { path: entry.path, score: Math.round(score * 1000) / 1000, symbols: symbols.map(({ item }) => item), headings: headings.map(({ item }) => item) };
    })
    .sort((a, b) => b.score - a.score || compare(a.path, b.path))
    .slice(0, limit);
}
