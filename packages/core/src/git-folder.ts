import { namesGitFolder } from '@orc/contracts';

const NAME = '.git';
/** Stands for a quote. It says nothing itself, but it ends the name of a variable. */
const QUOTE = '\0';

const ANY = /\*|\$\{[^}]*\}|\$\w+(?:\[[^\]\s]*\])?|\$[@*#?$!-]|[$@+!](?=\()/.source;
const PARTS = new RegExp(
  [
    `(?<any>(?:${ANY})(?:${QUOTE}|${ANY})*)`,
    // One character: `?`, `[a-z]` and `{a..z}`.
    String.raw`(?<one>\?|\[[^\]\s]+\]|\{[^{},\s]*\.\.[^{},\s]*\})`,
    String.raw`(?<end>[\s;&|<>()=:/\\])`,
    '[^]',
  ].join('|'),
  'gu',
);

/**
 * Whether a word with globs, braces or variables could become `.git`. A word made of nothing else,
 * such as `*` or `$dir`, doesn't count. Follows all readings at once instead of building a pattern
 * from the word, which an agent could make endlessly slow.
 */
const canBecomeGitFolder = (text: string): boolean => {
  /** How much of the name each reading has so far. */
  let found = new Set([0]);
  /** For each open brace: the readings before it, and those its earlier choices led to. */
  let braces: { before: Set<number>; after: Set<number> }[] = [];
  const step = (next: (count: number) => number[]) => {
    found = new Set([...found].flatMap(next).filter(count => count <= NAME.length));
  };
  // At the start of the name it leaves at least one character to the rest of the word.
  const fillIn = () => step(count => (count === 0 ? [0, 1, 2, 3] : [1, 2, 3, 4].filter(to => to >= count)));

  for (const { 0: part, groups } of text.toLowerCase().matchAll(PARTS)) {
    const brace = braces.at(-1);
    if (part === QUOTE) continue;
    if (groups?.any) fillIn();
    else if (groups?.one) step(count => [count + 1]);
    else if (part === '{') braces.push({ before: found, after: new Set() });
    else if (brace && (part === ',' || part === '}')) {
      for (const count of found) brace.after.add(count);
      found = part === ',' ? brace.before : brace.after;
      if (part === '}') braces.pop();
    } else if (groups?.end || part === ',' || part === '}') {
      if (found.has(NAME.length)) return true;
      found = new Set([0]);
      if (/\s/.test(part)) braces = [];
      // What came out of `$(…)` can go on as part of a word.
      if (part === ')') fillIn();
    } else step(count => (NAME[count] === part ? [count + 1] : []));
  }
  return found.has(NAME.length);
};

/** Characters given by their number, as in `$'\x67'` or, in PowerShell, `` `u{67} ``. */
const NUMBERED = /[\\`](?:x([\da-f]{1,2})|u\{?([\da-f]{1,8})\}?|(0?[0-7]{1,3}))/gi;
const readNumbered = (command: string): string =>
  command.replace(NUMBERED, (_, hex?: string, unicode?: string, octal?: string) =>
    String.fromCharCode(octal ? parseInt(octal, 8) : parseInt(hex ?? unicode ?? '', 16)),
  );

/**
 * Stricter than `namesGitFolder`: also true when the shell could put the name together. For
 * commands that would never ask again. A name that a program or several variables build can't be
 * recognised, like one in a script.
 */
export const mayNameGitFolder = (command: string): boolean =>
  [command, readNumbered(command)].some(text => {
    if (namesGitFolder(text)) return true;
    const words = text.replace(/[\\`^]\n/g, '').replace(/\$?["'\u2018-\u201e]|[`^]/g, QUOTE);
    // A backslash separates folders on Windows and is an escape in Bash.
    return canBecomeGitFolder(words) || canBecomeGitFolder(words.replaceAll('\\', ''));
  });
