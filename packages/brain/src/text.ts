import { createHash } from 'node:crypto';

/** Same order on every machine; localeCompare depends on the system language. */
export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Repository path of `path` seen from `dir`. Null when it leaves the repository. */
export function joinPath(dir: string, path: string): string | null {
  const out = dir === '' ? [] : dir.split('/');
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.pop() === undefined) return null;
  }
  return out.join('/');
}

/**
 * One harmless line. Repository text and notes end up in prompts, where a line break would let
 * them imitate a heading, and invisible or direction-changing characters could hide something
 * from the owner that an agent still reads.
 */
export function oneLine(text: string, max: number): string {
  const line = text
    .slice(0, max * 4 + 200)
    // They only choose the look of the character before them, but can carry a whole hidden text.
    .replace(/\p{Variation_Selector}/gu, '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length <= max ? line : `${cutAt(line, max - 1).trimEnd()}…`;
}

/** Never leaves half a surrogate pair. */
export const cutAt = (text: string, max: number): string => {
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};

/** `loadHTTPConfig2` -> load, HTTP, Config2. */
export const splitWords = (text: string): string[] =>
  text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

const IRREGULAR = new Map(
  ('sent send,built build,left leave,kept keep,found find,made make,ran run,chosen choose,chose choose,gone go,got get,written write,wrote write,begun begin,began begin,' +
    'taken take,took take,given give,gave give,broken break,broke break,lost lose,held hold,shown show,known know,thrown throw,told tell,caught catch').split(',').map(pair => pair.split(' ') as [string, string]),
);
const ENDINGS = ['ations', 'ation', 'ating', 'ated', 'ates', 'ate', 'ings', 'ing', 'ions', 'ion', 'ers', 'er', 'ors', 'or', 'ed', 'es', 'ous', 'als', 'al', 's', 'e'];

/**
 * The part that `merged`, `merging` and `merge` share. Rough, and only good for comparing: some
 * results aren't words, and now and then two words with nothing in common meet.
 */
export function stem(word: string): string {
  const text = word.toLowerCase();
  const once = shorten(IRREGULAR.get(text) ?? text);
  // `dangerous` first becomes `danger`, which by itself is shortened too.
  return once === text ? once : shorten(once);
}

function shorten(text: string): string {
  if (text.length < 4 || !/^[a-z]+$/.test(text)) return text;
  if (text.endsWith('ies')) return `${text.slice(0, -3)}y`;
  if (text.length > 6 && text.endsWith('nce')) return `${text.slice(0, -2)}t`;
  const ending = ENDINGS.find(end => text.endsWith(end) && text.length - end.length >= (end.length > 2 || end === 'al' ? 4 : 3));
  if (!ending || (ending === 's' && /(?:ss|us|is)$/.test(text))) return text;
  const rest = text.slice(0, -ending.length);
  if (!/[aeiouy]/.test(rest)) return text;
  // `planned` and `plan`, but not `call`.
  return ending.length > 1 && /([bdgmnprt])\1$/.test(rest) ? rest.slice(0, -1) : rest;
}

/**
 * A cautious guess without a tokenizer: English and code are near 3.5 characters a token,
 * other scripts can need a token for each character.
 */
export function estimateTokens(text: string): number {
  let other = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) other++;
  return Math.ceil((text.length - other) / 3.5 + other);
}

/** Readable, and unique for `key` even when two keys look alike as words. */
export function makeId(prefix: string, key: string): string {
  const words = key.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(-40).replace(/^-|-$/g, '');
  return `${prefix}_${words}_${createHash('sha256').update(key).digest('hex').slice(0, 8)}`;
}
