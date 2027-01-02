import { baseOf, compare, dirOf, splitWords, stem } from './text.ts';
import { queryTerms, STOP_WORDS } from './search.ts';
import type { Steps } from './slices.ts';
import type { FileEntry, HeadingEntry, SymbolEntry } from './types.ts';
import { UsageIndex } from './usage.ts';

/** How much a word counts, by where it stands. */
const WEIGHT = { stem: 6, folder: 2.5, symbol: 3, local: 1, about: 1.2, signature: 0.5, heading: 1.5, fileAbout: 2, use: 0.5 };
/** Of BM25: how soon one more mention stops counting, and how much a long file has to have more of them. */
const SATURATION = 3;
const LENGTH = 0.5;

/** More than any file can get for its words alone. */
const ASKED_NAME = 3;
const ASKED_PATH = 5;
/** What a test keeps of its score, unless the question is about tests. It repeats the words of what it tests. */
const OF_TEST = 0.4;
/** Of a word in the comment of a symbol, compared with one in its name. */
const OF_ABOUT = 0.6;

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|e2e|testing|fixtures)\/|[._-](?:test|spec|bench)\.|(?:^|\/)test_|_test\.\w+$/;
export const isTestPath = (path: string): boolean => TEST_PATH.test(path);

/** Something in a file that an answer can show. */
export type Piece = { kind: 'symbol'; symbol: SymbolEntry } | { kind: 'heading'; heading: HeadingEntry };

interface Words {
  entry: FileEntry;
  all: Map<string, number>;
  total: number;
  pieces: { piece: Piece; name: Set<string>; rest: Set<string>; weight: number }[];
}

/** Of names and comments, which don't change as long as the entry is the same. */
const known = new WeakMap<FileEntry, Words>();
const stems = new Map<string, string>();
const MAX_STEMS = 100_000;

function stemOf(word: string): string {
  let found = stems.get(word);
  if (found === undefined) {
    found = stem(word);
    // Names of a hostile project must not fill the memory for good.
    if (stems.size >= MAX_STEMS) stems.clear();
    stems.set(word, found);
  }
  return found;
}

const stemsOf = (text: string): string[] => splitWords(text).map(stemOf);

function wordsOf(entry: FileEntry): Words {
  const before = known.get(entry);
  if (before) return before;
  const all = new Map<string, number>();
  let total = 0;
  const count = (words: readonly string[], weight: number): void => {
    for (const word of words) all.set(word, (all.get(word) ?? 0) + weight);
    total += words.length * weight;
  };
  const stemName = baseOf(entry.path).replace(/\..*$/, '');
  const isIndex = /^(?:index|main|mod|lib|__init__)$/.test(stemName);
  count(isIndex ? stemsOf(baseOf(dirOf(entry.path))) : stemsOf(stemName), WEIGHT.stem);
  count(stemsOf(dirOf(entry.path)), WEIGHT.folder);
  count(stemsOf(entry.about ?? ''), WEIGHT.fileAbout);
  const pieces: Words['pieces'] = [];
  for (const symbol of entry.symbols) {
    const name = stemsOf(symbol.name);
    const about = stemsOf(symbol.about ?? '');
    const signature = stemsOf((symbol.signature ?? '').replace(symbol.name, ' '));
    count(name, symbol.container ? WEIGHT.local : WEIGHT.symbol);
    count(about, WEIGHT.about);
    count(signature, WEIGHT.signature);
    pieces.push({ piece: { kind: 'symbol', symbol }, name: new Set(name), rest: new Set(about), weight: WEIGHT_OF_KIND[symbol.kind] ?? 1 });
  }
  for (const [name] of entry.uses) count(stemsOf(name), WEIGHT.use);
  for (const heading of entry.headings) {
    const name = stemsOf(heading.text);
    count(name, WEIGHT.heading);
    pieces.push({ piece: { kind: 'heading', heading }, name: new Set(name), rest: new Set(), weight: 0.6 });
  }
  const words = { entry, all, total, pieces };
  known.set(entry, words);
  return words;
}

/** What only describes data explains less than what works with it. */
const WEIGHT_OF_KIND: Partial<Record<SymbolEntry['kind'], number>> = { const: 0.7, type: 0.7, interface: 0.8, property: 0.7, selector: 0.4, keyframes: 0.4, namespace: 0.5 };

export interface Question {
  terms: string[];
  /** Written like a name in code, so one of them is probably meant exactly. */
  names: Set<string>;
  /** Lower case. */
  paths: string[];
  wantsTests: boolean;
  /** Besides the names there are only words such as "who uses". */
  isOnlyNames: boolean;
}

const AROUND_NAMES = new Set('who what where which uses use used using calls call called callers caller users usages defined definition declared source code show find tested tests test covers cover it file'.split(' '));

const MAX_QUESTION = 4000;
const MAX_TERMS = 24;

export function readQuestion(query: string): Question {
  const text = query.slice(0, MAX_QUESTION);
  const words = (text.match(/[\w$#@./\\-]+/g) ?? []).map(word => word.replaceAll('\\', '/').replace(/^[./-]+|[./-]+$/g, '')).filter(Boolean);
  const paths = words.filter(word => /\/|\.[a-z]\w{0,9}$/i.test(word)).slice(0, 20);
  const isList = words.length <= 3;
  const isCode = (word: string): boolean => /[a-z\d][A-Z]|_|\$|^[A-Z]{2,}\w*$/.test(word);
  const names = new Set(words.flatMap(word => word.split(/[./#]/)).filter(word => /^[\w$]+$/.test(word) && (isList || isCode(word))));
  const terms = [...new Set(queryTerms(text).map(stemOf))].slice(0, MAX_TERMS);
  const plain = words.filter(word => !word.split(/[./#]/).some(isCode));
  const isOnlyNames = plain.length < words.length && plain.every(word => AROUND_NAMES.has(word.toLowerCase()) || STOP_WORDS.has(word.toLowerCase()));
  return { terms, names, isOnlyNames, paths: paths.map(path => path.toLowerCase()), wantsTests: /\b(?:tests?|specs?|tested|covers?|covered)\b/i.test(text) };
}

/** All entries of a project, prepared for questions. */
export interface Corpus {
  entries: ReadonlyMap<string, FileEntry>;
  files: Words[];
  /** In how many files each word is. */
  spread: Map<string, number>;
  average: number;
  usage: UsageIndex;
}

export function* buildCorpus(entries: readonly FileEntry[]): Steps<Corpus> {
  const files: Words[] = [];
  const spread = new Map<string, number>();
  let total = 0;
  for (const entry of entries) {
    yield;
    const words = wordsOf(entry);
    if (words.total === 0) continue;
    files.push(words);
    total += words.total;
    for (const word of words.all.keys()) spread.set(word, (spread.get(word) ?? 0) + 1);
  }
  return { entries: new Map(entries.map(entry => [entry.path, entry])), files, spread, average: total / Math.max(1, files.length), usage: yield* UsageIndex.build(entries) };
}

/** A word of the question, and how much each word of the project that fits it counts. */
type Term = Map<string, number>;
const PREFIX = 0.7;
const MAX_LONGER = 30;

/** `hand` also finds `handover`, for less. */
function* readTerms({ terms }: Question, { files, spread }: Corpus): Steps<Term[]> {
  const rarity = (word: string): number => Math.log(1 + (files.length - spread.get(word)! + 0.5) / (spread.get(word)! + 0.5));
  const found = terms.map(term => new Map(spread.has(term) ? [[term, rarity(term)]] : []));
  let count = 0;
  for (const word of spread.keys()) {
    if (++count % 500 === 0) yield;
    terms.forEach((term, i) => {
      if (term.length >= 4 && word.length > term.length && word.startsWith(term) && found[i]!.size < MAX_LONGER) found[i]!.set(word, Math.min(rarity(word), found[i]!.get(term) ?? Infinity) * PREFIX);
    });
  }
  return found.filter(term => term.size > 0);
}

const valueOf = (term: Term): number => Math.max(...term.values());

export interface RankedFile {
  entry: FileEntry;
  score: number;
  /** Was asked for by its path. */
  isNamed: boolean;
  /** Best first, only those that fit. */
  pieces: { piece: Piece; score: number; isNamed: boolean }[];
}

/**
 * Files and what in them fits a question, best first. Words are compared by their stems and weighed
 * by how rare they are in this project.
 */
export function* rankFiles(corpus: Corpus, question: Question): Steps<RankedFile[]> {
  const terms = yield* readTerms(question, corpus);
  const most = terms.reduce((sum, term) => sum + valueOf(term), 0) || 1;
  const ranked: RankedFile[] = [];
  for (const words of corpus.files) {
    yield;
    const file = rate(words, question, terms, corpus.average, most);
    if (file.score > 0) ranked.push(file);
  }
  const byScore = (a: RankedFile, b: RankedFile): number => b.score - a.score || compare(a.entry.path, b.entry.path);
  ranked.sort(byScore);
  help(ranked, question, corpus.usage);
  return ranked.sort(byScore);
}

/** How many of the best files help those around them, and how much. */
const HELPERS = 25;
const HELP = 0.5;

/**
 * What several good files have to do with is probably good too, even when its own words fit less.
 * A file that everybody uses, such as one with basic types, gets little from each of them.
 */
function help(ranked: RankedFile[], question: Question, usage: UsageIndex): void {
  const files = new Map(ranked.map(file => [file.entry.path, file]));
  const extra = new Map<string, number>();
  for (const { entry, score } of ranked.slice(0, HELPERS)) {
    const near = usage.nearOf(entry.path);
    for (const path of near) extra.set(path, (extra.get(path) ?? 0) + (score * HELP) / Math.sqrt(near.size + usage.nearOf(path).size));
  }
  for (const [path, more] of extra) {
    const file = files.get(path);
    if (file) file.score += isTestPath(path) && !question.wantsTests ? more * OF_TEST : more;
  }
}

function rate({ entry, all, total, pieces }: Words, question: Question, terms: readonly Term[], average: number, most: number): RankedFile {
  let text = 0;
  const room = SATURATION * (1 - LENGTH + (LENGTH * total) / average);
  for (const term of terms) {
    let best = 0;
    for (const [word, value] of term) {
      const count = all.get(word) ?? 0;
      if (count > 0) best = Math.max(best, (value * count * (SATURATION + 1)) / (count + room));
    }
    text += best;
  }
  const path = entry.path.toLowerCase();
  const isNamed = question.paths.some(named => path === named || path.endsWith(`/${named}`));
  const fits = pieces
    .map(({ piece, name, rest, weight }) => {
      let score = 0;
      for (const term of terms) {
        let best = 0;
        for (const [word, value] of term) best = Math.max(best, name.has(word) ? value : rest.has(word) ? value * OF_ABOUT : 0);
        score += best;
      }
      const isExact = piece.kind === 'symbol' && question.names.has(piece.symbol.name);
      return { piece, score: (score / most) * weight + (isExact ? ASKED_NAME : 0), isNamed: isExact };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  // Both parts are near 1 when everything fits. Many words in one place say more than the same words spread over a file.
  let score = ((text / most) * 2) / (SATURATION + 1) + (fits[0]?.score ?? 0);
  if (isTestPath(entry.path) && !question.wantsTests) score *= OF_TEST;
  if (isNamed) score += ASKED_PATH;
  return { entry, score, isNamed, pieces: fits };
}
