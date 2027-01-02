import type { Collector } from './collector.ts';
import { MAX_HEADING, MAX_LINE } from './limits.ts';
import type { Steps } from './slices.ts';
import { oneLine } from './text.ts';

export interface FrontMatter {
  /** Null when the file has none. */
  yaml: string | null;
  bodyLine: number;
}

/** Where the text after the front matter starts, counted in lines. */
export function frontMatter(lines: readonly string[]): FrontMatter {
  if (lines[0]?.trimEnd() !== '---') return { yaml: null, bodyLine: 0 };
  // A missing end must not turn the whole file into front matter.
  for (let i = 1; i < Math.min(lines.length, 200); i++) {
    if (lines[i]!.trimEnd() === '---') return { yaml: lines.slice(1, i).join('\n'), bodyLine: i + 1 };
  }
  return { yaml: null, bodyLine: 0 };
}

/** Collects headings and returns the first paragraph. */
export function* readMarkdown(lines: readonly string[], out: Collector): Steps<string | null> {
  let fence: string | null = null;
  let paragraph: string[] = [];
  let intro: string | null = null;
  const endParagraph = (): void => {
    intro ??= introFrom(paragraph);
    paragraph = [];
  };
  for (let i = frontMatter(lines).bodyLine; i < lines.length; i++) {
    yield;
    const raw = lines[i]!;
    const line = raw.length > MAX_LINE ? raw.slice(0, MAX_LINE) : raw;
    const text = line.trim();
    const mark = /^(?:`{3,}|~{3,})/.exec(text)?.[0];
    if (fence !== null) {
      if (mark?.startsWith(fence) && mark === text) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      endParagraph();
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[ \t]/.exec(line);
    if (heading) {
      endParagraph();
      out.heading(cleanHeading(text.slice(heading[1]!.length)), heading[1]!.length, i + 1);
    } else if (paragraph.length === 1 && /^(?:=+|-{2,})$/.test(text)) {
      out.heading(cleanHeading(paragraph[0]!), text[0] === '=' ? 1 : 2, i);
      paragraph = [];
    } else if (text === '') endParagraph();
    else if (paragraph.length < 12) paragraph.push(text);
  }
  endParagraph();
  return intro;
}

export const cleanHeading = (text: string): string => oneLine(plain(text).replace(/[ \t]#+[ \t]*$/, ''), MAX_HEADING);

/** Without link targets, emphasis and code marks. */
const plain = (text: string): string =>
  text
    .slice(0, MAX_LINE)
    .replace(/!?\[([^[\]]{0,300})\]\([^()]{0,500}\)/g, '$1')
    .replace(/[`*]|<[^<>]{0,300}>/g, '');

function introFrom(lines: readonly string[]): string | null {
  // Tables, lists, quotes, badges and HTML say little about a project in one line.
  if (lines.length === 0 || /^(?:[|>\-+*<]|\d+\.|\[!\[|!\[)/.test(lines[0]!)) return null;
  const text = oneLine(plain(lines.join(' ')), 400);
  return text.length < 20 ? null : text;
}
