import { commentLinesAbove } from './comments.ts';
import { blobHash } from './indexer.ts';
import { blockEnd } from './lines.ts';
import { cleanHeading } from './markdown.ts';
import type { FileEntry, HeadingEntry, SymbolEntry } from './types.ts';

/** The text of a file now, in the folder of whoever asks. Null when it isn't there or may not be read. */
export type ReadText = (path: string) => Promise<string | null>;

/** Lines of a file, counted from 0. The last one belongs to it. */
export interface Range {
  start: number;
  end: number;
}

/** Larger than what gets into the index, so that a file which has grown a little is still read. */
const MAX_TEXT = 1_000_000;
const MAX_COMMENT_LINES = 12;
const COMMENT = /^\s*(?:\/\/|\/?\*|#(?!\w)|--)/;
const IMPORT = /^\s*(?:import|from|using|use|#include)\b/;

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (name: string): string => `(?<![\\w$#-])${escape(name)}(?![\\w$-])`;

/**
 * A file as it is now. The index describes the last commit, and an agent asks about the folder it
 * is changing. So when the text is another one, everything is looked up in it again by its name.
 */
export class CurrentFile {
  readonly entry: FileEntry;
  readonly lines: readonly string[];
  /** The index was made from this very text, so its line numbers are right. */
  readonly isSame: boolean;

  private constructor(entry: FileEntry, text: string) {
    this.entry = entry;
    this.lines = text.split('\n').map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
    this.isSame = isSameText(entry, text);
  }

  static async open(entry: FileEntry, read: ReadText): Promise<CurrentFile | null> {
    const text = await Promise.resolve().then(() => read(entry.path)).catch(() => null);
    return typeof text !== 'string' || text.length > MAX_TEXT || text.slice(0, 8000).includes('\0') ? null : new CurrentFile(entry, text);
  }

  /** Null when it is gone. */
  symbol(symbol: SymbolEntry, depth = 0): Range | null {
    if (this.isSame) return this.#within(symbol.line - 1, (symbol.end ?? symbol.line) - 1);
    const owner = depth < 3 ? this.entry.symbols.find(({ name, kind }) => name === symbol.container && kind !== 'namespace') : undefined;
    const around = owner && owner !== symbol ? this.symbol(owner, depth + 1) : null;
    const start = this.#declaration(symbol, around);
    return start === null ? null : { start, end: blockEnd(this.lines, start) };
  }

  /** Up to the next heading that isn't below it. */
  heading(heading: HeadingEntry): Range | null {
    const isIt = (line: string | undefined): boolean => line !== undefined && cleanHeading(line.trim().replace(/^#+/, '')) === heading.text;
    const start = this.isSame ? heading.line - 1 : this.lines.findIndex(line => /^ {0,3}#{1,6}[ \t]/.test(line) && isIt(line));
    if (!isIt(this.lines[start])) return null;
    let end = start;
    while (end + 1 < this.lines.length && !((/^ {0,3}(#{1,6})[ \t]/.exec(this.lines[end + 1]!)?.[1]?.length ?? 7) <= heading.level)) end++;
    return { start, end };
  }

  /** Where the comment above a line begins, or the line itself. */
  withComment(start: number): number {
    const above = commentLinesAbove(this.lines.slice(Math.max(0, start - MAX_COMMENT_LINES), start));
    return above === '' ? start : start - above.split('\n').length;
  }

  /** Lines with this word, counted from 1. Without comments and imports. */
  mentions(name: string, max: number): number[] {
    const word = new RegExp(wholeWord(name));
    const found: number[] = [];
    for (let i = 0; i < this.lines.length && found.length < max; i++) {
      const line = this.lines[i]!;
      if (line.length <= 2000 && line.includes(name) && !COMMENT.test(line) && !IMPORT.test(line) && word.test(line)) found.push(i + 1);
    }
    return found;
  }

  #within(start: number, end: number): Range | null {
    return start < 0 || start >= this.lines.length ? null : { start, end: Math.max(start, Math.min(end, this.lines.length - 1)) };
  }

  /** The line that declares it, judged by what stands around the name. Of several, the one nearest to where it was. */
  #declaration({ name, line: expected }: SymbolEntry, around: Range | null): number | null {
    const word = wholeWord(name);
    const announced = new RegExp(`(?:^|[\\s(,;])(?:class|interface|enum|struct|type|trait|function\\*?|func|fun|fn|def|const|let|var|val|static|define|namespace|module|record|signal|class_name|mod|mixin|union|macro_rules!)\\s+${word}`);
    const member = new RegExp(`^\\s*(?:(?:public|private|protected|internal|static|async|export|override|readonly|abstract|get|set)\\s+)*${word}\\??\\s*(?:[:=].*(?:=>|function\\b|\\($)|(?:<.*>)?\\(.*(?:\\{|=>|:)\\s*$)`);
    const typed = new RegExp(`^\\s*(?!return\\b|new\\b|await\\b|throw\\b|else\\b)[\\w<>[\\],.*&():~]+\\s[^=;]*${word}\\s*\\([^;]*$`);
    let best: number | null = null;
    let bestScore = -Infinity;
    this.lines.forEach((raw, i) => {
      const line = raw.length > 2000 ? raw : raw.trimEnd();
      if (line.length > 2000 || !line.includes(name) || COMMENT.test(line)) return;
      const fit = announced.test(line) || /^(?:\$|--|[.#])/.test(name) ? 3 : member.test(line) ? 2 : typed.test(line) ? 1 : 0;
      if (fit === 0) return;
      const isInside = around !== null && i > around.start && i <= around.end;
      const score = fit + (isInside ? 4 : 0) - Math.abs(i + 1 - expected) / 1e6;
      if (score > bestScore) [best, bestScore] = [i, score];
    });
    return best;
  }
}

/** Git may have written another line break into the folder than it has in the commit. */
function isSameText({ hash, parser }: FileEntry, text: string): boolean {
  // The line parsers count a lonely \r as a line of its own.
  if (hash === null || (parser !== 'tree-sitter' && /\r(?!\n)/.test(text))) return false;
  const hashOf = (content: string): string => blobHash(new TextEncoder().encode(content));
  return hash === hashOf(text) || (text.includes('\r\n') && hash === hashOf(text.replaceAll('\r\n', '\n')));
}
