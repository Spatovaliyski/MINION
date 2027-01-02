import { newCommand, UNKNOWN, type Link, type Part, type Step } from './script.ts';

const QUOTED = '"[^"\\n]*(?:"|$|(?=\\n))';
const PLACE = `(?:${QUOTED}|[^\\s,;="&|<>])+`;
const VALUE = `(?:${QUOTED}|[^\\s="&|<>])+`;
/** What stands between `if` and its command. */
const IF = new RegExp(`^if\\s+(?:(?:/i|not)\\s+)*(?:(?:exist|defined|errorlevel|cmdextversion)[\\s,;=]+${PLACE}|${VALUE}\\s*==\\s*${VALUE}|${VALUE}\\s+(?:equ|neq|lss|leq|gtr|geq)\\s+${VALUE})\\s*`, 'i');
const ELSE = /^else(?=[\s(])\s*/i;
/** Up to the end of a command, which in brackets is also the bracket. */
const TO_END = new RegExp(`^(?:${QUOTED}|[^"&|\\n])*`);
const TO_BRACKET = new RegExp(`^(?:${QUOTED}|[^"&|\\n)])*`);
const SETS = /^set\s+(?:\/a\s+)?"?([^=\s"]+)=([^"\n]*)"?\s*$/i;
const LOOP = /^for\s+((?:\/[dlrf]\s+(?:(?![(%])\S+\s+)?)*)%%?([a-z])\s+in\s*\(([^)]*)\)\s*do\s+/i;

/** `%name%`, `!name!`, and `%f` of a loop. */
const partsOf = (text: string, quoted: boolean, loops: ReadonlySet<string>): Part[] => {
  const parts: Part[] = [];
  let at = 0;
  for (const found of text.matchAll(/%([^%\s:]+)(:[^%]*)?%|!([^!\s:]+)(:[^!]*)?!|%%?~?[a-z]*?([a-z0-9*])/gi)) {
    const [all, name, change, late, lateChange, loop] = found;
    if (loop !== undefined && !loops.has(loop.toLowerCase()) && !/^%%?~|^%\d/.test(all)) continue;
    if (found.index > at) parts.push({ kind: 'text', value: text.slice(at, found.index), quoted });
    parts.push({ kind: 'variable', name: (name ?? late ?? loop)!.toLowerCase(), change: change ?? lateChange ?? '', quoted });
    at = found.index + all.length;
  }
  if (at < text.length) parts.push({ kind: 'text', value: text.slice(at), quoted });
  return parts;
};

/** Reads a line of cmd.exe. It never fails: cmd takes everything for something. */
export const readCmd = (text: string): Step[] => {
  const steps: Step[] = [];
  const loops = new Set<string>();
  let command = newCommand(';');
  let line = '';
  let word: Part[] | null = null;
  let depth = 0;
  /** After an `if` nobody knows whether a variable was set. */
  let isMaybe = false;
  const endWord = () => {
    if (word) command.words.push({ parts: word });
    word = null;
  };
  const end = (link: Link) => {
    endWord();
    if (command.words.length + command.redirects.length > 0) steps.push(command);
    command = newCommand(link);
    line = '';
  };

  let at = 0;
  let quoted = false;
  let piece = '';
  const endPiece = (isQuoted: boolean) => {
    if (piece === '' && !isQuoted) return;
    (word ??= []).push(...(piece === '' ? [{ kind: 'text', value: '', quoted: true } as const] : partsOf(piece, isQuoted, loops)));
    piece = '';
  };

  while (at < text.length) {
    const sign = text[at]!;
    const isStart = line === '' && !quoted && piece === '' && word === null;
    // Only keeps the line from being shown.
    if (isStart && sign === '@') {
      at += 1;
      continue;
    }
    if (isStart && /[a-z]/i.test(sign)) {
      const rest = text.slice(at);
      const condition = (IF.exec(rest) ?? ELSE.exec(rest))?.[0];
      if (condition !== undefined) {
        at += condition.length;
        isMaybe = true;
        if (command.link !== '|') command.link = '&&';
        continue;
      }
      const loop = LOOP.exec(rest);
      if (loop) {
        loops.add(loop[2]!.toLowerCase());
        // What `for /f` reads is the output of a program, or what is in a file.
        const values = /\/f/i.test(loop[1]!) ? [UNKNOWN] : loop[3]!.split(/[\s,;]+/).filter(Boolean);
        const start = /\/r\s+(\S+)/i.exec(loop[1]!)?.[1];
        steps.push({ ...newCommand(';'), assigns: loop[2]!.toLowerCase(), words: values.map(value => ({ parts: partsOf(start ? `${start}\\${value}` : value, true, loops) })) });
        at += loop[0].length;
        continue;
      }
      const [whole] = (depth > 0 ? TO_BRACKET : TO_END).exec(rest)!;
      const set = SETS.exec(whole);
      if (set) {
        steps.push({ ...newCommand(isMaybe && command.link !== '|' ? '&&' : command.link), assigns: set[1]!.toLowerCase(), words: [{ parts: partsOf(set[2]!, true, loops) }] });
        at += whole.length;
        continue;
      }
    }
    at += 1;
    if (sign === '"') {
      endPiece(quoted);
      quoted = !quoted;
      word ??= [];
    } else if (quoted && sign !== '\n') piece += sign;
    else if (sign === '^') {
      if (text[at] === '\r') at += 1;
      piece += text[at] === '\n' ? '' : (text[at] ?? '');
      at += 1;
    } else if (/[\s,;=]/.test(sign)) {
      endPiece(false);
      endWord();
      if (sign === '\n') {
        quoted = false;
        end(';');
      }
    } else if (sign === '&' || sign === '|') {
      endPiece(false);
      const isDouble = text[at] === sign;
      if (isDouble) at += 1;
      end(isDouble ? (sign === '&' ? '&&' : '||') : sign === '&' ? ';' : '|');
    } else if (sign === '(' && word === null && piece === '') depth += 1;
    else if (sign === ')') {
      depth = Math.max(0, depth - 1);
      endPiece(false);
      end(';');
    } else if (sign === '<' || sign === '>') {
      // `2>` names a stream.
      if (/^\d$/.test(piece)) piece = '';
      endPiece(false);
      endWord();
      const isMore = text[at] === '>';
      if (isMore) at += 1;
      if (/^&\d/.test(text.slice(at))) {
        at += 2;
        continue;
      }
      const to = /^\s*(?:"([^"]*)"|([^\s&|<>()]+))/.exec(text.slice(at));
      if (!to) continue;
      at += to[0].length;
      const file = { parts: partsOf(to[1] ?? to[2]!, true, loops) };
      if (sign === '<') {
        command.readsFile = true;
        command.reads = file;
      } else command.redirects.push({ op: isMore ? '>>' : '>', to: file });
    } else {
      piece += sign;
      line += sign;
    }
  }
  endPiece(quoted);
  end(';');
  return steps;
};
