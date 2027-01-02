import { newCommand, textWord, Unreadable, type Command, type Link, type Part, type Step, type Word } from './script.ts';

const SPACE = /[ \t\r]/;
// Only these. To Bash, every other space of Unicode is a letter.
const ENDS_WORD = /[ \t\r\n;&|<>()]/;
const VARIABLE = /[A-Za-z_]\w*|[0-9@*#?$!-]/y;
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const NUMBERED = /\\(?:x([\da-f]{1,2})|u([\da-f]{1,4})|U([\da-f]{1,8})|([0-7]{1,3})|([\s\S]))/gi;

/** `$'…'`, where characters can be given by their number. */
const unescape = (text: string): string =>
  text.replace(NUMBERED, (_, hex?: string, short?: string, long?: string, octal?: string, other?: string) => {
    if (other !== undefined) return ESCAPES[other] ?? `\\${other}`;
    const code = octal ? parseInt(octal, 8) : parseInt(hex ?? short ?? long ?? '0', 16);
    return code > 0x10ffff ? '\ufffd' : String.fromCodePoint(code);
  });

interface HereDoc {
  end: string;
  isIndented: boolean;
  isPlain: boolean;
  command: Command;
}

/** Reads Bash, and what is close enough to it: sh, zsh. Knows the shape only, not what a word stands for. */
class Reader {
  readonly #text: string;
  #at = 0;
  #docs: HereDoc[] = [];

  constructor(text: string) {
    this.#text = text;
  }

  all(): Step[] {
    const steps = this.#list(false);
    if (this.#docs.length > 0) throw new Unreadable('A here-document has no end');
    return steps;
  }

  /** The text between double quotes, without them. */
  quotedText(): Word {
    const parts: Part[] = [];
    while (this.#at < this.#text.length) this.#insideQuotes(parts);
    return { parts };
  }

  #is(sign: string): boolean {
    return this.#text.startsWith(sign, this.#at);
  }

  #take(sign: string): boolean {
    if (!this.#is(sign)) return false;
    this.#at += sign.length;
    return true;
  }

  /** `inner`: up to the bracket that closes it. */
  #list(inner: boolean): Step[] {
    const steps: Step[] = [];
    let depth = 0;
    let cases = 0;
    let command = newCommand(';');
    const end = (link: Link) => {
      if (command.words.length + command.redirects.length > 0 || command.reads) steps.push(command);
      command = newCommand(link);
    };

    while (this.#at < this.#text.length) {
      const sign = this.#text[this.#at]!;
      if (SPACE.test(sign)) this.#at += 1;
      else if (this.#take('\\\r\n') || this.#take('\\\n')) continue;
      else if (sign === '\n') {
        this.#at += 1;
        end(';');
        this.#readDocs();
      } else if (sign === '#') this.#skipLine();
      else if (this.#take('&>>') || this.#take('&>')) this.#redirect(command, this.#text[this.#at - 2] === '>' ? '>>' : '>');
      else if (this.#take('&&')) end('&&');
      else if (this.#take('||')) end('||');
      else if (this.#take('|&') || this.#take('|')) end('|');
      else if (this.#take('&')) end('&');
      else if (this.#take(';')) end(';');
      else if (this.#is('<(') || this.#is('>(')) command.words.push(this.#word());
      else if (sign === '<' || sign === '>') this.#arrow(command);
      else if (sign === '(') {
        this.#at += 1;
        const { link } = command;
        end(';');
        steps.push({ kind: 'open', link });
        depth += 1;
      } else if (sign === ')') {
        // `a)` of a `case` has no bracket before it.
        if (depth === 0 && cases === 0) {
          if (!inner) throw new Unreadable('A bracket is closed that was never opened');
          this.#at += 1;
          end(';');
          return steps;
        }
        this.#at += 1;
        end(';');
        if (depth > 0) {
          depth -= 1;
          steps.push({ kind: 'close' });
        }
      } else {
        const digits = /\d+(?=[<>])/y;
        digits.lastIndex = this.#at;
        const stream = digits.exec(this.#text);
        if (stream) {
          this.#at += stream[0].length;
          this.#arrow(command);
          continue;
        }
        const start = this.#at;
        const word = this.#word();
        if (this.#at === start) throw new Unreadable('A sign that has no meaning here');
        const [first] = word.parts;
        const isPlain = word.parts.length === 1 && first?.kind === 'text' && !first.quoted;
        if (isPlain && first.value === 'case') cases += 1;
        if (isPlain && first.value === 'esac') cases -= 1;
        const last = word.parts.at(-1);
        // `list=(a b)`
        if (this.#is('(') && last?.kind === 'text' && !last.quoted && /^\w+\+?=$/.test(last.value) && word.parts.length === 1) {
          this.#at += 1;
          for (const step of this.#list(true)) {
            if (step.kind !== 'command') continue;
            for (const item of step.words) command.words.push({ parts: [{ kind: 'text', value: last.value.replace(/\+?=$/, '+='), quoted: false }, ...item.parts] });
          }
        } else command.words.push(word);
      }
    }
    if (inner || depth > 0) throw new Unreadable('A bracket is not closed');
    end(';');
    this.#readDocs();
    return steps;
  }

  #skipLine(): void {
    const end = this.#text.indexOf('\n', this.#at);
    this.#at = end === -1 ? this.#text.length : end;
  }

  #arrow(command: Command): void {
    if (this.#take('<<<')) command.input = this.#nextWord();
    else if (this.#take('<<')) {
      const isIndented = this.#take('-');
      const word = this.#nextWord();
      const end = word.parts.map(part => (part.kind === 'text' ? part.value : '')).join('');
      this.#docs.push({ end, isIndented, isPlain: word.parts.some(part => part.kind === 'text' && part.quoted), command });
    } else if (this.#take('<&')) {
      this.#nextWord();
      command.readsFile = true;
    } else if (this.#take('<>') || this.#take('<')) {
      command.reads = this.#nextWord();
      command.readsFile = true;
    } else if (this.#take('>>')) this.#redirect(command, '>>');
    else if (this.#take('>|')) this.#redirect(command, '>');
    else if (this.#take('>&')) {
      // `2>&1` names a stream, `>&file` a file.
      if (/^\d*-?(?=[\s;&|<>()]|$)/.exec(this.#text.slice(this.#at, this.#at + 8))?.[0]) this.#nextWord();
      else this.#redirect(command, '>');
    } else {
      this.#at += 1;
      this.#redirect(command, '>');
    }
  }

  #redirect(command: Command, op: '>' | '>>'): void {
    command.redirects.push({ op, to: this.#nextWord() });
  }

  #nextWord(): Word {
    while (this.#at < this.#text.length && (SPACE.test(this.#text[this.#at]!) || this.#is('\\\n'))) this.#at += this.#is('\\\n') ? 2 : 1;
    const word = this.#word();
    if (word.parts.length === 0) throw new Unreadable('A file name is missing');
    return word;
  }

  #readDocs(): void {
    for (const { end, isIndented, isPlain, command } of this.#docs.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        // Bash takes the end of the text for the end of the document.
        if (this.#at >= this.#text.length) break;
        const next = this.#text.indexOf('\n', this.#at);
        const line = this.#text.slice(this.#at, next === -1 ? undefined : next).replace(/\r$/, '');
        this.#at = next === -1 ? this.#text.length : next + 1;
        if ((isIndented ? line.replace(/^\t+/, '') : line) === end) break;
        lines.push(line);
      }
      const body = lines.join('\n');
      command.input = isPlain ? textWord(body) : new Reader(body).quotedText();
    }
  }

  #word(): Word {
    const parts: Part[] = [];
    const start = this.#at;
    let hasBackslash = false;
    const add = (value: string, quoted: boolean) => {
      const last = parts.at(-1);
      if (last?.kind === 'text' && last.quoted === quoted) last.value += value;
      else parts.push({ kind: 'text', value, quoted });
    };
    while (this.#at < this.#text.length) {
      const sign = this.#text[this.#at]!;
      if (this.#is('<(') || this.#is('>(')) {
        if (parts.length > 0) break;
        this.#at += 2;
        parts.push({ kind: 'feed', steps: this.#list(true) });
      } else if (ENDS_WORD.test(sign)) break;
      else if (sign === '\\') {
        const next = this.#text[this.#at + 1];
        this.#at += 2;
        if (next === '\n') continue;
        if (next === '\r' && this.#take('\n')) continue;
        if (next !== undefined && /[\w.$%-]/.test(next)) hasBackslash = true;
        add(next ?? '\\', true);
      } else if (sign === "'") {
        const end = this.#text.indexOf("'", this.#at + 1);
        if (end === -1) throw new Unreadable('A quote is not closed');
        add(this.#text.slice(this.#at + 1, end), true);
        this.#at = end + 1;
      } else if (this.#is("$'")) {
        const found = /\$'((?:[^'\\]|\\[\s\S])*)'/y;
        found.lastIndex = this.#at;
        const match = found.exec(this.#text);
        if (!match) throw new Unreadable('A quote is not closed');
        this.#at += match[0].length;
        add(unescape(match[1]!), true);
      } else if (sign === '"' || this.#is('$"')) {
        this.#at += sign === '"' ? 1 : 2;
        add('', true);
        for (;;) {
          if (this.#at >= this.#text.length) throw new Unreadable('A quote is not closed');
          if (this.#take('"')) break;
          this.#insideQuotes(parts);
        }
      } else if (sign === '$' || sign === '`') {
        if (!this.#expansion(parts, false)) {
          this.#at += 1;
          add(sign, false);
        }
      } else {
        this.#at += 1;
        add(sign, false);
      }
    }
    return { parts, ...(hasBackslash && { typed: this.#text.slice(start, this.#at) }) };
  }

  #insideQuotes(parts: Part[]): void {
    const sign = this.#text[this.#at]!;
    let value = sign;
    if (sign === '\\') {
      const next = this.#text[this.#at + 1] ?? '';
      this.#at += 2;
      value = next === '\n' ? '' : '$`"\\'.includes(next) ? next : `\\${next}`;
    } else if ((sign === '$' || sign === '`') && this.#expansion(parts, true)) return;
    else this.#at += 1;
    const last = parts.at(-1);
    if (last?.kind === 'text' && last.quoted) last.value += value;
    else parts.push({ kind: 'text', value, quoted: true });
  }

  /** False when it is only a dollar sign. */
  #expansion(parts: Part[], quoted: boolean): boolean {
    if (this.#take('`')) {
      const found = /((?:[^`\\]|\\[\s\S])*)`/y;
      found.lastIndex = this.#at;
      const match = found.exec(this.#text);
      if (!match) throw new Unreadable('A quote is not closed');
      this.#at += match[0].length;
      parts.push({ kind: 'run', steps: new Reader(match[1]!.replace(/\\([`$\\])/g, '$1')).all(), quoted });
      return true;
    }
    if (this.#is('$((')) {
      const end = this.#text.indexOf('))', this.#at);
      if (end !== -1 && !this.#text.slice(this.#at, end).includes('\n')) {
        this.#at = end + 2;
        parts.push({ kind: 'text', value: '0', quoted });
        return true;
      }
    }
    if (this.#take('$(')) {
      // Here-documents in it belong to it.
      const outer = this.#docs;
      this.#docs = [];
      const steps = this.#list(true);
      this.#docs = outer;
      parts.push({ kind: 'run', steps, quoted });
      return true;
    }
    if (this.#take('${')) {
      const start = this.#at;
      let depth = 1;
      while (depth > 0) {
        const sign = this.#text[this.#at];
        if (sign === undefined) throw new Unreadable('A bracket is not closed');
        if (sign === '\\') this.#at += 1;
        if (sign === '{') depth += 1;
        if (sign === '}') depth -= 1;
        this.#at += 1;
      }
      const inner = this.#text.slice(start, this.#at - 1);
      const [name = ''] = /^(?:[A-Za-z_]\w*(?:\[[@*]\])?|[0-9@*#?$!-])/.exec(inner) ?? [];
      const change = inner.slice(name.length);
      parts.push({ kind: 'variable', name: name.replace(/\[.\]$/, ''), change, quoted });
      // What is run in there runs, whatever becomes of its output.
      if (/\$\(|`/.test(change)) {
        const { parts: more } = new Reader(change).quotedText();
        for (const part of more) if (part.kind === 'run') parts.push(part);
      }
      return true;
    }
    VARIABLE.lastIndex = this.#at + 1;
    const name = VARIABLE.exec(this.#text)?.[0];
    if (name === undefined) return false;
    this.#at += 1 + name.length;
    parts.push({ kind: 'variable', name, change: '', quoted });
    return true;
  }
}

/** Throws `Unreadable`. */
export const readBash = (text: string): Step[] => new Reader(text).all();
