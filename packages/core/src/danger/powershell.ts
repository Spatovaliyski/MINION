import { newCommand, Unreadable, WITHOUT_SLASH, type Command, type Link, type Part, type Step, type Word } from './script.ts';

// To PowerShell these are spaces too. `\s` has the rest of them.
const SPACE = /[^\S\n]|\u0085/;
const ENDS_WORD = /[\s\u0085;|&,)}<>]/;
/** PowerShell takes each of them for a hyphen. */
const DASH = /[\u2013-\u2015]/;
const SINGLE = /['\u2018-\u201b]/;
const DOUBLE = /["\u201c-\u201e]/;
const ASSIGNMENT = /(?:\[[\w.[\]]+\]\s*)?\$(?:\{([^}]+)\}|((?:\w+:)?\w+))[ \t]*(?:\+|\?\?)?=(?!=)[ \t]*/y;
const LOOP = /\(\s*\$(\w+)\s+in\s/iy;
const VARIABLE = /\$(?:\{([^}]*)\}|((?:(?:env|global|script|local|private|using|variable):)?(?:\w+|[$?^]))(?:::?)?)/iy;
/** `.TrimEnd('\')`: the same folder. */
const CUTS_SLASH = /\??\.trimend\(\s*(?:'[\\/]+'|"[\\/]+"|\[(?:system\.)?io\.path\]::(?:alt)?directoryseparatorchar)\s*\)/iy;
const MEMBER = /\??\.(\w+)(\()?/y;
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', 0: '\0', '\n': '', '\r': '' };

/** Methods that say enough, so that nothing after them may hide them. */
const TELLING = /^(?:delete|kill|download\w+)$/;

/** Reads PowerShell. Knows the shape only, not what a word stands for. */
class Reader {
  readonly #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text;
  }

  all(): Step[] {
    return this.#list(null);
  }

  #is(sign: string): boolean {
    return this.#text.startsWith(sign, this.#at);
  }

  #take(sign: string): boolean {
    if (!this.#is(sign)) return false;
    this.#at += sign.length;
    return true;
  }

  #match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.#at;
    return pattern.exec(this.#text);
  }

  #list(until: ')' | '}' | null): Step[] {
    const steps: Step[] = [];
    let command = newCommand(';');
    let isJoined = false;
    const end = (link: Link) => {
      if (command.words.length + command.redirects.length > 0) steps.push(command);
      command = newCommand(link);
      isJoined = false;
    };
    const add = (word: Word) => {
      command.words.push(isJoined ? { ...word, isJoined } : word);
      isJoined = false;
    };

    for (;;) {
      const sign = this.#text[this.#at];
      if (sign === undefined) {
        if (until !== null) throw new Unreadable('A bracket is not closed');
        end(';');
        return steps;
      }
      const isStart = command.words.length === 0;
      if (SPACE.test(sign)) this.#at += 1;
      else if (this.#take('`\r\n') || this.#take('`\n')) continue;
      else if (sign === '\n') {
        this.#at += 1;
        // A list goes on in the next line.
        if (!isJoined) end(';');
      } else if (this.#take('<#')) {
        const close = this.#text.indexOf('#>', this.#at);
        this.#at = close === -1 ? this.#text.length : close + 2;
      } else if (sign === '#') {
        const line = this.#text.indexOf('\n', this.#at);
        this.#at = line === -1 ? this.#text.length : line;
      } else if (sign === until) {
        this.#at += 1;
        end(';');
        return steps;
      } else if (sign === ')' || sign === '}') throw new Unreadable('A bracket is closed that was never opened');
      else if (this.#take('&&')) end('&&');
      else if (this.#take('||')) end('||');
      else if (this.#take('|')) end('|');
      else if (this.#take(';')) end(';');
      else if (sign === ',') {
        this.#at += 1;
        isJoined = true;
      } else if (sign === '&' && isStart) {
        this.#at += 1;
        command.isCall = true;
      } else if (this.#take('&')) end('&');
      else if (sign === '.' && isStart && /[\s\u0085]/.test(this.#text[this.#at + 1] ?? '')) {
        this.#at += 1;
        command.isCall = true;
      } else if (this.#arrow(command)) continue;
      else if (sign === '<') throw new Unreadable('PowerShell has no input from a file');
      else {
        const assigned = isStart && command.assigns === undefined ? this.#match(ASSIGNMENT) : null;
        if (assigned) {
          this.#at += assigned[0].length;
          command.assigns = (assigned[1] ?? assigned[2]!).toLowerCase();
          continue;
        }
        const start = this.#at;
        const word = this.#word();
        if (this.#at === start) throw new Unreadable('A sign that has no meaning here');
        add(word);
        const [first] = word.parts;
        if (isStart && first?.kind === 'text' && !first.quoted && first.value.toLowerCase() === 'foreach') this.#loop(steps, command);
      }
    }
  }

  /** `foreach ($file in …)`: a command of its own that gives the variable its value. */
  #loop(steps: Step[], command: Command): void {
    while (SPACE.test(this.#text[this.#at] ?? '')) this.#at += 1;
    const found = this.#match(LOOP);
    if (!found) return;
    this.#at += found[0].length;
    const values = this.#list(')');
    const last = values.at(-1);
    if (last?.kind === 'command') last.assigns = found[1]!.toLowerCase();
    steps.push(...values);
    command.words = [{ parts: [{ kind: 'text', value: 'foreach-statement', quoted: false }] }];
  }

  #arrow(command: Command): boolean {
    const found = this.#match(/([\d*]?)(>>?)(&\d)?/y);
    if (!found) return false;
    this.#at += found[0].length;
    if (found[3] !== undefined) return true;
    while (SPACE.test(this.#text[this.#at] ?? '')) this.#at += 1;
    const to = this.#word();
    if (to.parts.length === 0) throw new Unreadable('A file name is missing');
    command.redirects.push({ op: found[2] as '>' | '>>', to });
    return true;
  }

  #word(): Word {
    const parts: Part[] = [];
    const add = (value: string, quoted: boolean) => {
      const last = parts.at(-1);
      if (last?.kind === 'text' && last.quoted === quoted) last.value += value;
      else parts.push({ kind: 'text', value, quoted });
    };
    for (;;) {
      const sign = this.#text[this.#at];
      if (sign === undefined || ENDS_WORD.test(sign)) break;
      if (sign === '`') {
        const next = this.#text[this.#at + 1] ?? '';
        this.#at += 2;
        add(ESCAPES[next] ?? next, true);
      } else if (/@['"]\r?\n/y.test(this.#text.slice(this.#at, this.#at + 4))) this.#hereString(parts);
      else if (SINGLE.test(sign)) {
        this.#at += 1;
        let value = '';
        for (;;) {
          const next = this.#text[this.#at];
          if (next === undefined) throw new Unreadable('A quote is not closed');
          this.#at += 1;
          if (SINGLE.test(next)) {
            if (!SINGLE.test(this.#text[this.#at] ?? '')) break;
            this.#at += 1;
          }
          value += next;
        }
        add(value, true);
      } else if (DOUBLE.test(sign)) {
        this.#at += 1;
        add('', true);
        for (;;) {
          const next = this.#text[this.#at];
          if (next === undefined) throw new Unreadable('A quote is not closed');
          if (DOUBLE.test(next)) {
            this.#at += 1;
            if (!DOUBLE.test(this.#text[this.#at] ?? '')) break;
          }
          this.#insideQuotes(parts);
        }
      } else if (this.#take('$(') || this.#take('@(')) this.#run(parts, false);
      else if (this.#take('@{')) parts.push({ kind: 'block', steps: this.#list('}') });
      else if (sign === '(') {
        // The arguments of a method, as in `[IO.File]::Delete('x')`, are a word of their own.
        if (parts.length > 0) break;
        this.#at += 1;
        this.#run(parts, false);
      } else if (sign === '{') {
        if (parts.length > 0) break;
        this.#at += 1;
        parts.push({ kind: 'block', steps: this.#list('}') });
      } else if (sign === '$' && this.#variable(parts, false)) continue;
      else {
        this.#at += 1;
        add(DASH.test(sign) ? '-' : sign, false);
      }
    }
    return { parts };
  }

  #run(parts: Part[], quoted: boolean): void {
    const part: Part = { kind: 'run', steps: this.#list(')'), quoted };
    parts.push(part);
    if (!quoted) this.#members(part);
  }

  /** `.FullName`, `.Delete()`: the last one counts, but for those that say enough. */
  #members(part: Extract<Part, { kind: 'run' | 'variable' }>): void {
    for (let found = this.#match(MEMBER); found; found = this.#match(MEMBER)) {
      const cut = this.#match(CUTS_SLASH);
      if (cut) {
        this.#at += cut[0].length;
        if (part.member === undefined) part.member = WITHOUT_SLASH;
        else if (!TELLING.test(part.member)) part.member = 'unknown';
        continue;
      }
      this.#at += found[0].length;
      const name = found[1]!.toLowerCase();
      if (part.member === undefined || !TELLING.test(part.member)) part.member = name;
      // Its arguments are read, so that what they run is seen.
      if (found[2] !== undefined && this.#list(')').length > 0 && part.member === name && !TELLING.test(name)) part.member = 'unknown';
    }
  }

  #variable(parts: Part[], quoted: boolean): boolean {
    const found = this.#match(VARIABLE);
    if (!found) return false;
    const name = (found[1] ?? found[2] ?? '').toLowerCase();
    // `$x::y` is no part of the name, and in a text the colon isn't either.
    this.#at += found[0].replace(/:+$/, '').length;
    const part: Part = { kind: 'variable', name: name.replace(/^(global|script|local|private|using|variable):/, ''), change: '', quoted };
    parts.push(part);
    if (!quoted) this.#members(part);
    const index = quoted ? null : this.#match(/\[[^\]]{0,200}\]/y);
    if (index) {
      this.#at += index[0].length;
      this.#members(part);
    }
    return true;
  }

  #insideQuotes(parts: Part[]): void {
    const sign = this.#text[this.#at]!;
    let value = sign;
    if (sign === '`') {
      const next = this.#text[this.#at + 1] ?? '';
      this.#at += 2;
      value = ESCAPES[next] ?? next;
    } else if (this.#take('$(')) return this.#run(parts, true);
    else if (sign === '$' && this.#variable(parts, true)) return;
    else this.#at += 1;
    const last = parts.at(-1);
    if (last?.kind === 'text' && last.quoted) last.value += value;
    else parts.push({ kind: 'text', value, quoted: true });
  }

  #hereString(parts: Part[]): void {
    const isPlain = this.#text[this.#at + 1] === "'";
    const start = this.#text.indexOf('\n', this.#at) + 1;
    const close = new RegExp(`(?:^|\\r?\\n)${isPlain ? "'" : '"'}@`, 'g');
    close.lastIndex = start - 1;
    const end = close.exec(this.#text);
    if (!end) throw new Unreadable('A text is not closed');
    const body = this.#text.slice(start, Math.max(start, end.index));
    this.#at = end.index + end[0].length;
    if (isPlain) parts.push({ kind: 'text', value: body, quoted: true });
    else {
      const inner = new Reader(body);
      parts.push({ kind: 'text', value: '', quoted: true });
      while (inner.#at < body.length) inner.#insideQuotes(parts);
    }
  }
}

/** Throws `Unreadable`. A carriage return alone ends a line as well. */
export const readPowerShell = (text: string): Step[] => new Reader(text.replace(/\r\n?/g, '\n')).all();
