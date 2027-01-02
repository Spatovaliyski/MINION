/** What the readers of the shells make of a command line, before anything in it is worked out. */

export type Part =
  | { kind: 'text'; value: string; quoted: boolean }
  /** `change`: what follows the name in `${name…}`. `member`: of an object in PowerShell. */
  | { kind: 'variable'; name: string; change: string; quoted: boolean; member?: string }
  /** `$(…)`, or `(…)` in PowerShell: its output is part of the word. */
  | { kind: 'run'; steps: Step[]; quoted: boolean; member?: string }
  /** `<(…)`: a file with the output. */
  | { kind: 'feed'; steps: Step[] }
  /** `{…}` in PowerShell. */
  | { kind: 'block'; steps: Step[] };

export interface Word {
  parts: Part[];
  /** Belongs to the word before it, after a comma in PowerShell. */
  isJoined?: boolean;
  /** As it was typed, when Bash took backslashes out of it that were probably meant as part of a path. */
  typed?: string;
}

export interface Redirect {
  op: '>' | '>>';
  to: Word;
}

/** What stands before a command. */
export type Link = ';' | '&&' | '||' | '|' | '&';

export interface Command {
  kind: 'command';
  link: Link;
  words: Word[];
  redirects: Redirect[];
  /** What it reads from the command line itself: a here-document or a here-string. */
  input: Word | null;
  /** Another file is its input. */
  readsFile: boolean;
  /** That file, when it has a name. */
  reads?: Word;
  /** The variable that gets its result, in PowerShell and cmd. */
  assigns?: string;
  /** Started with `&` or `.` in PowerShell, so even a quoted name is a program. */
  isCall?: boolean;
}

/** `open` and `close` stand around what runs in a shell of its own. */
export type Step = Command | { kind: 'open'; link: Link } | { kind: 'close' };

/** The text can't be read to its end. */
export class Unreadable extends Error {}

/** Signs that can't be typed and stand for what the text doesn't say. */
export const UNKNOWN = '\uE000';
export const FETCHED = '\uE001';
export const DECODED = '\uE002';
/** A process this command started itself. */
export const OWN_PROCESS = '\uE003';
/** An active `*`, any single character, and "something that a search found". */
export const STAR = '\uE010';
export const ONE = '\uE011';
export const FOUND = '\uE012';
/** Behind UNKNOWN: a file made by `<(…)`, of which the check knows what it holds. */
const FEEDS = 0xe020;
const MAX_FEEDS = 200;
export const feedSign = (index: number): string => (index < MAX_FEEDS ? UNKNOWN + String.fromCharCode(FEEDS + index) : UNKNOWN);
export const feedIndex = (text: string): number => (text.length === 2 && text[0] === UNKNOWN ? text.charCodeAt(1) - FEEDS : -1);
/** What a search found that left nothing out, such as `-Filter *`. */
export const FOUND_ALL = FOUND + STAR;
/** Of a search by name: FOUND_ALL when every name fits. */
export const foundWith = (isPicked: boolean): string => (isPicked ? FOUND : FOUND_ALL);
export const fitsAll = (pattern = ''): boolean => /^(?:[*\uE010]+(?:\.[*\uE010]+)?)?$/.test(pattern);

/** Stands for a member that only takes the slash from the end of a path. */
export const WITHOUT_SLASH = 'trimend(slash)';

export const isUnclear = (text: string): boolean => /[\uE000-\uE002]/.test(text);
/** Those signs in a command would be taken for ours. */
export const holdsOurSigns = (text: string): boolean => /[\uE000-\uE1FF]/.test(text);

export const textWord = (value: string, quoted = true): Word => ({ parts: [{ kind: 'text', value, quoted }] });

export const newCommand = (link: Link): Command => ({ kind: 'command', link, words: [], redirects: [], input: null, readsFile: false });
