import { newCommand, UNKNOWN, type Link, type Part, type Step } from './script.ts';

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
    if (/[a-z]/i.test(sign) && line === '' && !quoted && piece === '' && word === null) {
      const rest = text.slice(at);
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
      const set = SETS.exec(rest.split(/[&|\n]/, 1)[0]!);
      if (set) {
        steps.push({ ...newCommand(command.link), assigns: set[1]!.toLowerCase(), words: [{ parts: partsOf(set[2]!, true, loops) }] });
        at += rest.split(/[&|\n]/, 1)[0]!.length;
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
    } else if (sign === '(' && word === null && piece === '') continue;
    else if (sign === ')') {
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
      if (sign === '<') command.readsFile = true;
      else command.redirects.push({ op: isMore ? '>>' : '>', to: { parts: partsOf(to[1] ?? to[2]!, true, loops) } });
    } else {
      piece += sign;
      line += sign;
    }
  }
  endPiece(quoted);
  end(';');
  return steps;
};
