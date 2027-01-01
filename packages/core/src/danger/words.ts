import { FETCHED, ONE, STAR, UNKNOWN, WITHOUT_SLASH, type Part, type Step, type Word } from './script.ts';

export type Dialect = 'bash' | 'powershell' | 'cmd';

/** More readings of one word than this are not followed. */
const MAX_VALUES = 64;
const SPECIAL = '*?[]{},~ \t\n';
/** So that what was quoted isn't taken for a wildcard later. */
const hide = (text: string): string => text.replace(/[*?[\]{},~ \t\n]/g, sign => String.fromCharCode(0xe100 + SPECIAL.indexOf(sign)));
const unhide = (text: string): string => text.replace(/[\uE100-\uE10A]/g, sign => SPECIAL[sign.charCodeAt(0) - 0xe100]!);

const limited = (values: string[]): string[] => (values.length > MAX_VALUES ? [...values.slice(0, MAX_VALUES), UNKNOWN] : values);

/** `{a,b}` and `{1..3}`. The brackets in quotes are hidden by then. */
const braces = (text: string): string[] => {
  let depth = 0;
  let start = -1;
  const commas: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '{') {
      if (depth === 0) {
        start = at;
        commas.length = 0;
      }
      depth += 1;
    } else if (text[at] === ',' && depth === 1) commas.push(at);
    else if (text[at] === '}' && depth > 0) {
      depth -= 1;
      if (depth > 0) continue;
      const [before, after] = [text.slice(0, start), text.slice(at + 1)];
      if (commas.length === 0) {
        if (/\.\./.test(text.slice(start, at))) return braces(after).map(rest => before + ONE + rest);
        continue;
      }
      const cuts = [start, ...commas, at];
      const choices = limited(cuts.slice(1, MAX_VALUES + 2).flatMap((cut, i) => braces(text.slice(cuts[i]! + 1, cut))));
      // Once, not for each choice: with many brackets in a row that would never end.
      const rests = braces(after);
      return limited(choices.flatMap(choice => rests.map(rest => before + choice + rest)));
    }
  }
  return [text];
};

const wildcards = (text: string): string => text.replace(/[*]/g, STAR).replace(/\?/g, ONE).replace(/\[[^\]/\\]{1,200}\]/g, ONE);

export interface Reading {
  dialect: Dialect;
  home: string;
  /** Undefined when the text and the environment don't say. */
  variable(name: string): readonly string[] | undefined;
  /** Runs what is in the word and says what comes out of it. */
  output(steps: Step[], kind: 'run' | 'feed' | 'block'): readonly string[];
  /** Something is deleted or ended by a method of an object, as in `$file.Delete()`. */
  method(name: 'delete' | 'kill', values: readonly string[]): void;
}

/** The same place: the parts of a PowerShell object that lead to it, or are it. */
const SAME = new Set(['fullname', 'path', 'providerpath', 'localpath', 'value', 'tostring', 'id', 'trim', 'fullpath', 'definition', 'guid']);

const isMarked = (value: string): boolean => /[\uE001\uE002]/.test(value);

/** What was downloaded or decoded stays that, whatever part of it is taken. */
const unknownFrom = (values: readonly string[]): readonly string[] => (values.some(isMarked) ? values.filter(isMarked) : [UNKNOWN]);

const change = (values: readonly string[], how: string): readonly string[] => {
  if (how === '') return values;
  // Without a value the text would stop there, or take the other one.
  if (/^:?[-?+=]/.test(how)) return values;
  // Cutting off an ending stays in the same folder, unless what is cut goes over one.
  if (/^%%?[^/\\]*$/.test(how) || how === '#./') return values;
  return unknownFrom(values);
};

const valuesOf = (part: Part, reading: Reading): readonly string[] => {
  switch (part.kind) {
    case 'text':
      return [part.quoted ? hide(part.value) : part.value];
    case 'block':
      reading.output(part.steps, 'block');
      return [''];
    case 'feed':
      return reading.output(part.steps, 'feed');
    case 'variable':
    case 'run': {
      const plain = part.kind === 'run' ? reading.output(part.steps, 'run') : change(reading.variable(part.name) ?? [UNKNOWN], part.change);
      if (part.member === 'delete' || part.member === 'kill') reading.method(part.member, plain);
      const values = part.member === undefined || SAME.has(part.member) ? plain : part.member === WITHOUT_SLASH ? plain.map(value => value.replace(/[\\/]+$/, '')) : part.member.startsWith('download') ? [FETCHED] : unknownFrom(plain);
      // In Bash a value without quotes is split at its spaces. Elsewhere it stays one.
      return values.map(value => (part.quoted || reading.dialect !== 'bash' ? hide(value) : value.replace(/[{},~[\]*?]/g, hide)));
    }
  }
};

/** Every way a word can be read. An empty one that wasn't quoted is no word at all. */
export const readWord = ({ parts }: Word, reading: Reading): string[] => {
  const isAssignment = reading.dialect === 'bash' && parts[0]?.kind === 'text' && !parts[0].quoted && /^\w+\+?=/.test(parts[0].value);
  let texts = [''];
  for (const part of parts) {
    const values = valuesOf(part, reading);
    texts = limited(texts.flatMap(text => values.map(value => text + value)));
  }
  const isQuoted = parts.some(part => part.kind === 'text' && part.quoted) || reading.dialect !== 'bash';
  const { dialect, home } = reading;
  const isPlainStart = parts[0]?.kind === 'text' && (!parts[0].quoted || dialect === 'powershell');
  return texts.flatMap(text => {
    let pieces = dialect === 'bash' && !isAssignment ? braces(text) : [text];
    if (isPlainStart) {
      const tilde = String.fromCharCode(0xe100 + SPECIAL.indexOf('~'));
      if (dialect === 'powershell') pieces = pieces.map(piece => (piece.startsWith('~') || piece.startsWith(tilde) ? piece.replace(/^.(?=$|[\\/])/, home) : piece));
      if (dialect === 'bash') {
        pieces = pieces.map(piece => {
          const [before, rest] = isAssignment ? [piece.slice(0, piece.indexOf('=') + 1), piece.slice(piece.indexOf('=') + 1)] : ['', piece];
          if (!rest.startsWith('~')) return piece;
          // `~name` is somebody's folder, beside the owner's. `~+` and `~-` are where the shell is and was.
          if (/^~[+-]/.test(rest)) return before + UNKNOWN + rest.slice(2);
          return /^~(?:$|\/)/.test(rest) ? before + home + rest.slice(1) : `${before}${home}/../${rest.slice(1)}`;
        });
      }
    }
    const split = dialect === 'bash' && !isAssignment ? pieces.flatMap(piece => (piece === '' && isQuoted ? [''] : piece.split(/[ \t\n]+/).filter(Boolean))) : pieces;
    // PowerShell and cmd give their commands the wildcards, quoted or not.
    return split.map(piece => (dialect === 'bash' ? unhide(wildcards(piece)) : wildcards(unhide(piece))));
  });
};
