import { MAX_ABOUT } from './limits.ts';
import { oneLine } from './text.ts';

/** More of a comment than this is never looked at. */
const MAX_COMMENT = 3000;
/** `#` alone could be `#include`. */
const LINE_COMMENT = /^(?:\/\/|#(?= )|--(?= ))/;

/** The comment that ends on the line before `index`, as it is written. Empty without one. */
export function commentAbove(text: string, index: number): string {
  const start = Math.max(0, index - MAX_COMMENT);
  const end = index === 0 ? -1 : text.lastIndexOf('\n', index - 1);
  return end < start ? '' : commentLinesAbove(text.slice(start, end).split('\n'));
}

/** The comment at the end of these lines. */
export function commentLinesAbove(lines: readonly string[]): string {
  const last = lines.at(-1)?.trim() ?? '';
  let first = lines.length;
  if (last.endsWith('*/')) {
    // After code on the same line it belongs to that code.
    while (first > 0 && !lines[--first]!.includes('/*'));
    return /^\s*\/\*/.test(lines[first]!) ? lines.slice(first).join('\n') : '';
  }
  while (first > 0 && LINE_COMMENT.test(lines[first - 1]!.trim())) first--;
  return lines.slice(first).join('\n');
}

/** What a file says about itself at its top. Empty when the comment belongs to the first symbol. */
export function firstComment(text: string): string {
  const head = text.slice(0, MAX_COMMENT).replace(/^\uFEFF?(?:#!.*\r?\n)?\s*/, '');
  const comment = /^(?:\/\*[\s\S]*?\*\/|(?:(?:\/\/|# ).*(?:\r?\n|$))+|"""[\s\S]*?""")/.exec(head)?.[0];
  if (!comment) return '';
  const next = head.slice(comment.length);
  return /^[ \t]*\r?\n[ \t]*\r?\n/.test(next) || /\n\s*\r?\n$/.test(comment) || /^\s*(?:import|from|package|using|use|require|#include|extends)\b/.test(next) ? comment : '';
}

/** One line without comment signs. Empty for what isn't written for readers of the code. */
export function cleanComment(comment: string): string {
  const line = oneLine(
    comment.replace(/^[ \t]*(?:\/\*+|\*+\/|\*+|\/\/+!?|#+|--|[rR]?(?:"""|'''))|\*+\/|"""|'''|<\/?\w[^<>\n]{0,80}>/gm, ' ').replace(/(^|\s)@\w[\s\S]*/, ''),
    MAX_ABOUT,
  );
  return /^(?:eslint|prettier|biome|tslint|@ts-|copyright|licen[cs]ed?\b|spdx|noqa|region\b)|[-=]{6}/i.test(line) ? '' : line;
}
