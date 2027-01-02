import { MAX_PICTURES } from '@orc/contracts';

const FENCED = /^( {0,3})(`{3,}|~{3,})[^\n]*\n[^]*?(?:^ {0,3}\2[^\n]*$|(?![^]))/gm;
const INLINE_CODE = /`[^`\n]+`/g;
/** `![what](file)`, also with the path in angle brackets or a title behind it. */
const PICTURE = /!\[([^\]\n]{0,300})\]\(\s*(?:<([^>\n]{1,1000})>|([^\s()<>]{1,1000}))(?:\s+"[^"\n]*")?\s*\)/g;
/** An address on the web is never loaded. A single letter is a drive of Windows. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]+:/i;

const plainPath = (written: string): string => {
  try {
    return decodeURIComponent(written);
  } catch {
    return written;
  }
};

/** The picture files that an agent put into a message, each once. Where it writes about such a line, in code, it means none. */
export const picturesIn = (text: string): { what: string; file: string }[] => {
  const found = new Map<string, string>();
  for (const [, what = '', bracketed, plain = ''] of text.replace(FENCED, '').replace(INLINE_CODE, '').matchAll(PICTURE)) {
    const file = plainPath(bracketed ?? plain);
    if (!HAS_SCHEME.test(file) && !found.has(file)) found.set(file, what.trim());
  }
  return [...found].slice(0, MAX_PICTURES).map(([file, what]) => ({ what, file }));
};
