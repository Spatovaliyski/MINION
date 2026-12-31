/**
 * Globs come from repository files, so an agent or a stranger may have written them. Libraries
 * turn globs into regular expressions, and `*a*a*a*a*b` can then block the daemon for minutes.
 * This matcher never backtracks further than the last star. It knows `*`, `?`, `**` and
 * `{a,b}`; everything else is a literal character. Matching is case-sensitive, as in Git.
 */
const MAX_LENGTH = 200;
const MAX_ALTERNATIVES = 32;

export interface Glob {
  matches(path: string): boolean;
  /** Every match starts with this text. */
  prefix: string;
  /** Steps that matching has taken so far. */
  readonly work: number;
}

/** About a second. Ordinary projects need less than a hundredth of it. */
const MAX_WORK = 200_000_000;

/**
 * One match is quick, but a repository can hold thousands of globs for thousands of files. Counted
 * in steps and not in time, so that the same files give the same result on a busy computer.
 */
export class GlobBudget {
  #left: number;

  constructor(work = MAX_WORK) {
    this.#left = work;
  }

  get isUsedUp(): boolean {
    return this.#left <= 0;
  }

  /** Nothing matches once the budget is used up. The caller reports that. */
  matches(glob: Glob, path: string): boolean {
    if (this.isUsedUp) return false;
    const before = glob.work;
    const result = glob.matches(path);
    this.#left -= glob.work - before;
    return result;
  }
}

interface Counter {
  steps: number;
}

/** A plain folder (`src/auth` or `src/auth/`) covers everything below it. Null when not usable. */
export function compileGlob(source: string): Glob | null {
  let text = source.trim();
  while (text.startsWith('./')) text = text.slice(2);
  if (text.startsWith('/')) text = text.slice(1);
  if (text === '' || text.length > MAX_LENGTH || /[\\\p{Cc}]/u.test(text)) return null;
  const expanded = expandBraces(text);
  if (!expanded) return null;
  const patterns = expanded.map(pattern => pattern.split('/').filter(part => part !== '' && part !== '.'));
  if (patterns.some(parts => parts.length === 0 || parts.includes('..'))) return null;
  const count: Counter = { steps: 0 };
  return {
    prefix: commonPrefix(patterns.map(parts => /^[^*?]*/.exec(parts.join('/'))![0].replace(/\/+$/, ''))),
    get work() {
      return count.steps;
    },
    matches(path) {
      const parts = path.split('/');
      count.steps += parts.length;
      return patterns.some(pattern => matchParts(pattern, parts, count));
    },
  };
}

function matchParts(pattern: string[], path: string[], count: Counter): boolean {
  let p = 0;
  let i = 0;
  let star = -1;
  let mark = 0;
  while (i < path.length) {
    count.steps++;
    if (p < pattern.length && pattern[p] === '**') {
      star = p++;
      mark = i;
      // `a/**` means the files below a.
      if (p === pattern.length) return true;
    } else if (p < pattern.length && matchName(pattern[p]!, path[i]!, count)) {
      p++;
      i++;
      // The pattern named a folder. `src/*` keeps its usual meaning: only files directly in src.
      if (p === pattern.length && i < path.length && !/[*?]/.test(pattern[p - 1]!)) return true;
    } else if (star !== -1) {
      p = star + 1;
      i = ++mark;
    } else return false;
  }
  return p === pattern.length;
}

function matchName(pattern: string, name: string, count: Counter): boolean {
  let p = 0;
  let i = 0;
  let star = -1;
  let mark = 0;
  while (i < name.length) {
    count.steps++;
    if (pattern[p] === '*') {
      star = p++;
      mark = i;
    } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[i])) {
      p++;
      i++;
    } else if (star !== -1) {
      p = star + 1;
      i = ++mark;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

function expandBraces(text: string): string[] | null {
  let todo = [text];
  const done: string[] = [];
  while (todo.length > 0) {
    const next: string[] = [];
    for (const item of todo) {
      const close = item.indexOf('}');
      const open = close === -1 ? -1 : item.lastIndexOf('{', close);
      if (open === -1) done.push(item);
      else for (const option of item.slice(open + 1, close).split(',')) next.push(item.slice(0, open) + option + item.slice(close + 1));
      if (next.length + done.length > MAX_ALTERNATIVES) return null;
    }
    todo = next;
  }
  return done;
}

const commonPrefix = (items: string[]): string => {
  let prefix = items[0] ?? '';
  for (const item of items) while (!item.startsWith(prefix)) prefix = prefix.slice(0, -1);
  return prefix;
};
