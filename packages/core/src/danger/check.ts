import type { CommandToCheck, Danger } from '@orc/contracts';
import { readBash } from './bash.ts';
import { parametersOf, type Call, type Judge, type State } from './call.ts';
import { readCmd } from './cmd.ts';
import { Places, shown, type Surroundings } from './places.ts';
import { readPowerShell } from './powershell.ts';
import { DOWNLOADERS, foundBy, foundByFd, judgeCall, madeBy } from './programs.ts';
import { DECODED, feedIndex, feedSign, FETCHED, fitsAll, FOUND, foundWith, holdsOurSigns, isUnclear, ONE, OWN_PROCESS, STAR, Unreadable, UNKNOWN, type Command, type Step, type Word } from './script.ts';
import { readWord, type Dialect, type Reading } from './words.ts';

/** A longer one is not read. Whole files are written with a here-document. */
const MAX_LENGTH = 200_000;
/** Command lines inside of command lines. */
const MAX_DEPTH = 12;
/** Programs looked at in one command. Loops in loops could make it endless. */
const MAX_CALLS = 1000;
const MAX_SHOWN = 300;
/** Ways to read a text that is put together with `+`. */
const MAX_SUMS = 64;

const READERS: Record<Dialect, (text: string) => Step[]> = { bash: readBash, powershell: readPowerShell, cmd: readCmd };

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'esac', '!', '{', '}', 'time', 'function']);
const STARTS_BLOCK = new Set(['if', 'while', 'until']);
const ENDS_BLOCK = new Set(['fi', 'done', 'esac']);
const ZERO = new Set(['random', '#', '?', 'seconds', 'uid', 'euid', 'lineno', 'errorlevel', 'date', 'time', 'lastexitcode', '^']);
/** Only pick from what they get, or put it in another order. */
const PASSES_ON = new Set(['sort', 'uniq', 'head', 'tail', 'grep', 'egrep', 'rg', 'cat', 'tee', 'sort-object', 'select-object', 'select', 'sort', 'where-object', 'where', '?', 'get-unique', 'gu', 'select-string', 'sls', 'out-string']);
const LISTS = new Set(['get-childitem', 'gci', 'ls', 'dir']);
const EACH = new Set(['foreach-object', 'foreach', '%']);
const WHERE = new Set(['where-object', 'where', '?']);
/** What they write is no path: a day, a number, a commit. */
const HARMLESS = new Set(['date', 'get-date', 'uuidgen', 'new-guid', 'id', 'nproc', 'wc', 'seq', 'uname', 'get-random']);

/** Code that only prints the temporary folder. */
const PRINTS_TEMP = /^(?:import tempfile\s*;\s*)?(?:(?:console\.log|process\.stdout\.write|print)\()?(?:require\((['"])(?:node:)?os\1\)|os|tempfile)\.(?:tmpdir|gettempdir)\(\)\)?\s*;?$/;

const markOf = (texts: readonly string[]): string | undefined => [FETCHED, DECODED].find(mark => texts.some(text => text.includes(mark)));

const nameOf = (given: string): string =>
  given
    .replace(/^@/, '')
    .split(/[\\/]/)
    .at(-1)!
    .toLowerCase()
    .replace(/\.(?:exe|com|cmd|bat)$/, '');

const copyOf = (state: State): State => ({ ...state, variables: new Map(state.variables), links: new Map(state.links), fetched: new Set(state.fetched), folders: [...state.folders] });

/** What was made of one program: its name, and what it writes. */
interface Stage {
  name: string;
  output: readonly string[];
}

export class CommandCheck implements Judge {
  readonly isWindows: boolean;
  readonly isDirect: boolean;
  readonly home: string;
  readonly root: string;
  readonly tempDir: string;
  readonly #asked: CommandToCheck;
  readonly #world: Surroundings;
  readonly #places: Places;
  readonly #found: Danger[] = [];
  readonly #isCodex: boolean;
  /** What files made by `<(…)` hold. */
  readonly #feeds: (readonly string[])[] = [];
  #depth = 0;
  #calls = 0;

  constructor(world: Surroundings, asked: CommandToCheck) {
    this.#world = world;
    this.#asked = asked;
    this.isWindows = world.isWindows;
    this.isDirect = asked.isDirect;
    this.home = world.home;
    this.root = asked.root;
    this.tempDir = asked.tempDir;
    this.#isCodex = asked.shell === 'codex';
    this.#places = new Places(world, asked.root, asked.tempDir, asked.accountDir);
  }

  /** The worst of what it found. */
  result(): Danger | null {
    const { shell, command, cwd } = this.#asked;
    if (command.length > MAX_LENGTH || holdsOurSigns(command)) this.note(false, 'unread', null);
    else {
      const dialect = shell === 'powershell' ? 'powershell' : 'bash';
      const state: State = { cwd: cwd === null ? null : this.#places.absolute(cwd, null, dialect === 'bash'), variables: new Map(), links: new Map(), fetched: new Set(), folders: [], later: [] };
      this.#read(command, dialect, state);
      while (state.later.length > 0) this.#read(state.later.shift()!, 'bash', state);
    }
    return this.#found.find(({ isCertain }) => isCertain) ?? this.#found[0] ?? null;
  }

  // Reading ----------------------------------------------------------------

  #read(text: string, dialect: Dialect, state: State): readonly string[] {
    if (this.#depth >= MAX_DEPTH) {
      this.note(false, 'unread', null);
      return [UNKNOWN];
    }
    this.#depth += 1;
    try {
      return this.#walk(READERS[dialect](text), dialect, state);
    } catch (error) {
      // Brackets in brackets without end: too deep to follow is the same as not readable.
      if (!(error instanceof Unreadable || error instanceof RangeError)) throw error;
      this.note(false, 'unread', null);
      return [UNKNOWN];
    } finally {
      this.#depth -= 1;
    }
  }

  /** Goes through it as the shell would, and says what the last program writes. */
  #walk(steps: readonly Step[], dialect: Dialect, given: State): readonly string[] {
    let state = given;
    const outer: State[] = [];
    let line: Stage[] = [];
    let blocks = 0;
    for (const step of steps) {
      if (step.kind === 'close') {
        state = outer.pop() ?? state;
        continue;
      }
      if (step.link !== '|') line = [];
      if (step.kind === 'open') {
        outer.push(state);
        state = copyOf(state);
        continue;
      }
      if ((this.#calls += 1) > MAX_CALLS) {
        this.note(false, 'unread', null);
        return [UNKNOWN];
      }
      const { stage, opened } = this.#command(step, dialect, state, line, blocks > 0 || step.link === '&&' || step.link === '||');
      blocks = Math.max(0, blocks + opened);
      if (stage) line.push(stage);
    }
    const mark = markOf(line.flatMap(({ output }) => output));
    return mark !== undefined ? [mark] : (line.at(-1)?.output ?? ['']);
  }

  #command(step: Command, dialect: Dialect, state: State, line: readonly Stage[], isMaybe: boolean): { stage: Stage | null; opened: number } {
    const before = line.at(-1);
    const reading: Reading = {
      dialect,
      home: this.home,
      variable: name => this.#variable(name, dialect, state),
      output: (steps, kind) => {
        const output = this.#nested(steps, dialect, kind === 'block' || dialect === 'powershell' ? state : copyOf(state));
        return kind === 'feed' ? [markOf(output) ?? feedSign(this.#feeds.push(output) - 1)] : output;
      },
      method: (what, values) => {
        const call = this.#callOf(what, dialect, state);
        if (what === 'delete') for (const value of values) this.remove(value, call);
        else for (const value of values) if (!value.includes(OWN_PROCESS)) this.note(false, 'unknown_process', null);
      },
    };

    let words = step.words;
    let opened = 0;
    if (dialect === 'bash') {
      for (;;) {
        const plain = plainOf(words[0]);
        if (plain === null || !KEYWORDS.has(plain)) break;
        if (STARTS_BLOCK.has(plain)) opened += 1;
        if (ENDS_BLOCK.has(plain)) opened -= 1;
        words = words.slice(1);
        if (plain === 'time' && plainOf(words[0]) === '-p') words = words.slice(1);
      }
      const plain = plainOf(words[0]);
      if (plain === 'case') {
        for (const word of words.slice(1)) readWord(word, reading);
        return { stage: null, opened: opened + 1 };
      }
      if (plain === 'for' || plain === 'select') {
        const name = plainOf(words[1]) ?? '';
        const values = plainOf(words[2]) === 'in' ? words.slice(3).flatMap(word => readWord(word, reading)) : [UNKNOWN];
        state.variables.set(name, values);
        return { stage: null, opened: opened + 1 };
      }
      words = this.#assignments(words, reading, state, isMaybe);
    }

    const name = this.#nameOf(words[0], reading, step);
    // Its block is about each thing that comes in.
    if (dialect === 'powershell' && (EACH.has(name.text) || WHERE.has(name.text))) state.variables.set('_', before?.output ?? [UNKNOWN]);
    const args: string[] = [];
    const joined: boolean[] = [];
    /** For each word, where its values end in `args`. */
    const ends = new Map<Word, number>();
    for (const word of words.slice(1)) {
      if (dialect === 'powershell' && word.parts[0]?.kind === 'text' && word.parts[0].value === '+' && !word.parts[0].quoted) continue;
      const values = this.#typed(word, dialect) ?? readWord(word, reading);
      values.forEach((value, at) => {
        args.push(value);
        joined.push(dialect === 'powershell' && (word.isJoined === true || at > 0));
      });
      ends.set(word, args.length);
    }
    // `[[ a > b ]]` compares.
    const isTest = name.text === '[[';
    const here = this.#callOf(name.text, dialect, state);
    const read = step.reads && !isTest ? (this.#typed(step.reads, dialect) ?? readWord(step.reads, reading)) : [];
    for (const path of read) this.read(path, here);
    const held = this.#held(read, here);
    const input = step.input !== null ? [readWord(step.input, { ...reading, dialect: 'cmd' }).join('\n')] : (held ?? (before ? before.output : step.readsFile ? [UNKNOWN] : null));
    /** `curl … | awk 1 | sh`: a program in between doesn't make it somebody else's. */
    const mark = step.input === null && held === null ? markOf(line.flatMap(stage => stage.output)) : undefined;

    const written: string[] = [];
    if (!isTest) {
      for (const { op, to } of step.redirects) {
        for (const path of this.#typed(to, dialect) ?? readWord(to, reading)) {
          if (op === '>>') this.append(path, here);
          else this.overwrite(path, here);
          const place = this.absolute(path, here);
          if (place !== null) written.push(place.toLowerCase());
        }
      }
    }

    let output: readonly string[];
    if (name.isValue) output = this.#expression(words, name.values, { ...this.#callOf('', dialect, state), args, joined }, ends);
    else if (name.text === '') output = held && markOf(held) ? held : [''];
    else {
      const rest = name.values.slice(1);
      const file = (words[0] && this.#typed(words[0], dialect)?.[0]) ?? name.values[0] ?? name.text;
      const call: Call = { name: name.text, file, args: [...rest, ...args], joined: [...rest.map(() => false), ...joined], input, mark, dialect, state };
      if (!this.#moves(call)) judgeCall(call, this);
      output = this.#outputOf(call, before);
    }
    if (DOWNLOADERS.has(name.text) || [...(input ?? []), ...output].some(text => text.includes(FETCHED))) for (const place of written) state.fetched.add(place);
    if (step.assigns !== undefined) {
      this.#assign(step.assigns, output, state, isMaybe);
      return { stage: { name: '', output: [''] }, opened };
    }
    return { stage: { name: name.text, output }, opened };
  }

  /** What these files hold, as far as the command itself says it. */
  #held(files: readonly string[], call: Call): readonly string[] | null {
    const isFetched = (file: string): boolean => {
      const place = this.absolute(file, call);
      return file.includes(FETCHED) || (place !== null && call.state.fetched.has(place.toLowerCase()));
    };
    if (files.some(isFetched)) return [FETCHED];
    const fed = files.map(file => this.fed(file));
    return fed.some(Boolean) ? fed.flatMap(texts => texts ?? [UNKNOWN]) : null;
  }

  fed(file: string): readonly string[] | null {
    return this.#feeds[feedIndex(file)] ?? null;
  }

  #nested(steps: Step[], dialect: Dialect, state: State): readonly string[] {
    if (this.#depth >= MAX_DEPTH) {
      this.note(false, 'unread', null);
      return [UNKNOWN];
    }
    this.#depth += 1;
    try {
      return this.#walk(steps, dialect, state);
    } finally {
      this.#depth -= 1;
    }
  }

  /** Bash takes backslashes out. Who types `C:\Users` there means that folder all the same. */
  #typed(word: Word, dialect: Dialect): string[] | null {
    if (dialect !== 'bash' || !this.isWindows || word.typed === undefined || /[$`]/.test(word.typed)) return null;
    const text = word.typed.replace(/["']/g, '');
    return /^(?:[a-z]:|\\\\|[\w.~-]+\\)/i.test(text) ? [text.replace(/^~(?=\\|$)/, this.home).replaceAll('*', STAR).replaceAll('?', ONE)] : null;
  }

  #nameOf(word: Word | undefined, reading: Reading, step: Command): { text: string; values: string[]; isValue: boolean } {
    if (!word) return { text: '', values: [], isValue: step.assigns !== undefined };
    const [first] = word.parts;
    const { dialect } = reading;
    const isBare = first?.kind === 'text' && !first.quoted;
    // `[IO.File]::Delete`, which must not be taken for a wildcard.
    if (dialect === 'powershell' && isBare && first.value.includes('::')) return { text: first.value.toLowerCase(), values: [first.value], isValue: false };
    const values = readWord(word, reading);
    // In PowerShell a text, a variable or a number by itself is a value and no program. In cmd only what is assigned.
    const isValue = dialect === 'powershell' ? step.isCall !== true && (!isBare || /^[\d[@-]/.test(first.value)) : dialect === 'cmd' && step.assigns !== undefined;
    // A cut like `cd..` or `rd/s` has no space in cmd.
    const [text = ''] = values;
    const glued = dialect === 'cmd' && !isValue ? /^([a-z]+)((?:\/|\.\.|(?<=^(?:cd|chdir|rd|rmdir|md|mkdir|del|erase|dir|type|copy|move|ren|rename|start|pushd))\\).*)$/i.exec(text) : null;
    if (glued) return { text: nameOf(glued[1]!), values: [glued[1]!, glued[2]!], isValue };
    if (isValue) return { text: '', values, isValue };
    // `Where-Object`, and no wildcard.
    if (dialect === 'powershell' && text === ONE) return { text: '?', values: ['?'], isValue };
    return { text: /[\uE000-\uE002]/.test(text) ? text : nameOf(text), values, isValue };
  }

  /** `name=value` before a command, and what `export` and the like set. */
  #assignments(words: Word[], reading: Reading, state: State, isMaybe: boolean): Word[] {
    let rest = words;
    const declares = plainOf(words[0]);
    const isDeclaration = ['export', 'declare', 'local', 'readonly', 'typeset'].includes(declares ?? '');
    if (isDeclaration) rest = words.slice(1);
    if (declares === 'read' || declares === 'mapfile' || declares === 'readarray') for (const word of words.slice(1)) state.variables.set(plainOf(word) ?? '', [UNKNOWN]);
    if (declares === 'alias') for (const word of words.slice(1)) for (const text of readWord(word, reading)) this.#read(text.replace(/^[\w-]+=/, ''), 'bash', copyOf(state));
    while (rest.length > 0) {
      const first = rest[0]!.parts[0];
      const found = first?.kind === 'text' && !first.quoted ? /^(\w+)(\+?)=/.exec(first.value) : null;
      if (!found) {
        if (!isDeclaration) break;
        rest = rest.slice(1);
        continue;
      }
      const values = readWord(rest[0]!, reading).map(value => value.slice(found[0].length));
      this.#assign(found[1]!, found[2] === '+' ? [...values, ...(state.variables.get(found[1]!) ?? []).flatMap(old => values.map(value => old + value))] : values, state, isMaybe || found[2] === '+');
      rest = rest.slice(1);
    }
    return rest;
  }

  /** Where it may or may not happen, both values count. */
  #assign(name: string, values: readonly string[], state: State, isMaybe: boolean): void {
    const old = isMaybe ? (state.variables.get(name) ?? []) : [];
    state.variables.set(name, [...new Set([...old, ...values])]);
  }

  #variable(given: string, dialect: Dialect, state: State): readonly string[] | undefined {
    const known = state.variables.get(given);
    if (known) return known;
    if (dialect === 'powershell' && !given.startsWith('env:')) {
      if (given === 'home') return [this.home];
      if (given === 'pwd') return [state.cwd ?? UNKNOWN];
      if (given === 'pid') return [OWN_PROCESS];
      if (given === 'null') return [''];
      if (given === 'true' || given === 'false') return [given];
      return ZERO.has(given) ? ['0'] : undefined;
    }
    const name = given.replace(/^env:/, '').toUpperCase();
    if (given === '!' || given === '$') return [OWN_PROCESS];
    if (dialect !== 'powershell' && ZERO.has(given.toLowerCase())) return ['0'];
    if (name === (dialect === 'cmd' ? 'CD' : 'PWD')) return [state.cwd ?? UNKNOWN];
    if (['TEMP', 'TMP', 'TMPDIR'].includes(name)) return [this.tempDir];
    if (name === 'HOME' || name === 'USERPROFILE') return [this.home];
    if (name === 'HOMEDRIVE' && this.isWindows) return [this.home.slice(0, 2)];
    if (name === 'HOMEPATH' && this.isWindows) return [this.home.slice(2)];
    if (name === 'USER' || name === 'USERNAME') return [this.home.split(/[\\/]/).at(-1)!];
    const value = this.#world.env[name];
    return value === undefined ? undefined : [value];
  }

  // What programs write ------------------------------------------------------

  /** `'a','b'`, `$x`, `$x + '\y'`, `(…)`. */
  #expression(words: readonly Word[], first: readonly string[], call: Call, ends: ReadonlyMap<Word, number>): readonly string[] {
    const { args, joined, dialect } = call;
    if (words.length <= 1) return first;
    if (dialect === 'cmd' || words.slice(1).every(word => word.isJoined)) return [...first, ...args];
    if (plainOf(words[1]) !== '+') return [UNKNOWN];
    let sums = first;
    let at = 0;
    words.forEach((word, i) => {
      if (plainOf(word) !== '+') return;
      const next = words.findIndex((each, later) => later > i && plainOf(each) === '+');
      const from = at;
      at = ends.get(words.at(next === -1 ? -1 : next - 1)!) ?? at;
      const method = plainOf(words[i + 1]);
      // `'x' + [guid]::NewGuid()`: its first word is the name.
      const values = method?.includes('::') ? this.#ofDotNet({ ...call, name: method.toLowerCase(), args: args.slice(from + 1, at), joined: joined.slice(from + 1, at) }) : args.slice(from, at);
      sums = sums.flatMap(start => values.map(end => start + end));
      if (sums.length > MAX_SUMS) sums = [...sums.slice(0, MAX_SUMS), UNKNOWN];
    });
    return sums;
  }

  #outputOf(call: Call, before: Stage | undefined): readonly string[] {
    const { name, args, input, dialect, state } = call;
    const rest = args.filter(arg => !/^-/.test(arg));
    if (DOWNLOADERS.has(name) || /downloadstring|downloaddata/i.test(name)) return [FETCHED];
    if ((name === 'base64' && args.some(arg => /^(?:-\w*[dD]\w*|--d\w*)$/.test(arg))) || (name === 'xxd' && args.some(arg => /^-\w*r/.test(arg))) || (name === 'openssl' && args.includes('-d')) || /::frombase64string$/.test(name)) return [DECODED];
    // Whatever is done to it, it stays what it was.
    const marked = [...(input ?? []), ...args].find(text => /[\uE001\uE002]/.test(text));
    if (marked && !['jq', 'grep', 'awk', 'head', 'wc', 'node', 'python', 'python3'].includes(name)) return [marked.includes(FETCHED) ? FETCHED : DECODED];
    if (HARMLESS.has(name)) return ['0'];
    if (name.includes('::')) return this.#ofDotNet(call);
    if (/^(?:node|bun|python3?|py)$/.test(name) && args.length === 2 && /^-[pec]$/.test(args[0]!) && PRINTS_TEMP.test(args[1]!.trim())) return [this.tempDir];
    switch (name) {
      case 'echo':
      case 'write-output':
      case 'write-host':
        return dialect === 'powershell' ? args : [args.filter((arg, at) => at > 1 || !/^-[neE]+$/.test(arg)).join(' ')];
      case 'printf':
        return args.length > 1 && /^%[sb](?:\\n|\\0)?$/.test(args[0]!) ? [args.slice(1).join('\n')] : args.length === 1 ? [args[0]!.replaceAll('\\n', '\n')] : [UNKNOWN];
      case 'pwd':
      case 'get-location':
      case 'gl':
        return [state.cwd ?? UNKNOWN];
      case 'jobs':
        return [OWN_PROCESS];
      case 'whoami':
        return [this.home.split(/[\\/]/).at(-1)!];
      case 'mktemp':
      case 'new-temporaryfile':
        return [`${this.tempDir}/${FOUND}`];
      case 'realpath':
      case 'cygpath':
      case 'readlink':
      case 'resolve-path':
      case 'rvpa':
      case 'convert-path':
      case 'get-item':
      case 'gi':
        return rest.length > 0 ? [rest.at(-1)!] : [UNKNOWN];
      case 'join-path': {
        const [start = UNKNOWN, ...more] = rest;
        return [[start, ...more].join('/')];
      }
      case 'new-item':
      case 'ni':
      case 'md':
      case 'mkdir': {
        const made = dialect === 'powershell' ? madeBy(call) : [];
        return made.length > 0 ? made : [UNKNOWN];
      }
      case 'start-process':
      case 'saps':
        return [OWN_PROCESS];
      case 'get-process':
      case 'gps':
      case 'ps':
        return dialect === 'powershell' && rest.length > 0 ? rest.map(each => `process:${each}`) : [UNKNOWN];
      case 'git': {
        const text = args.join(' ');
        if (/\brev-parse\b.*--show-toplevel/.test(text)) return this.isOwn('.', this.#callOf('git', dialect, state)) === 'own' ? [this.root] : [UNKNOWN];
        if (/\brev-parse\b|\bdescribe\b|\brev-list\b/.test(text) && !/git-(?:common-)?dir|--git-path/.test(text)) return ['0'];
        return /\b(?:ls-files|diff\b.*--name-only)/.test(text) ? [`./${FOUND}`] : [UNKNOWN];
      }
      case 'find':
        return foundBy(args).found;
      case 'cat':
      case 'type':
      case 'get-content':
      case 'gc':
        // Without a file it hands on what it gets.
        if (rest.length === 0 && dialect !== 'powershell') return input ?? [UNKNOWN];
        return this.#held(rest.length > 0 ? rest : (input ?? []), call) ?? [UNKNOWN];
      default:
    }
    if (LISTS.has(name)) return this.#listed(args, dialect);
    if (['fd', 'fdfind', 'rg', 'grep'].includes(name) && (!before || name === 'fd')) {
      const places = rest.slice(1).filter(arg => /[\\/]|^\.\.?$/.test(arg));
      const sign = name.startsWith('fd') ? foundByFd(args) : FOUND;
      return (places.length > 0 ? places : ['.']).map(place => `${place}/${sign}`);
    }
    if (before && PASSES_ON.has(name)) return before.output.map(text => (/^(?:head|tail|sort\S*|cat|tee|uniq)$/.test(name) ? text : text.replaceAll(STAR, FOUND)));
    return [UNKNOWN];
  }

  /** What is usual for temporary files. `[IO.Path]::GetTempPath()` comes as a name and, in brackets, what it is given. */
  #ofDotNet({ name, args, joined, dialect, state }: Call): readonly string[] {
    const end = args.findIndex((_, at) => at > 0 && !joined[at]);
    const given = end === -1 ? args : args.slice(0, end);
    // What is added to it with `+`. Any other operator can make something else of it.
    const added = end === -1 ? [] : args.slice(end);
    if (added.some(text => text.startsWith('-')) || joined.slice(end === -1 ? args.length : end).some(Boolean)) return [UNKNOWN];
    const [first = UNKNOWN, ...more] = given;
    const made = (): string => {
      switch (name.replace(/^\[system\./, '[')) {
        case '[guid]::newguid':
        case '[io.path]::getrandomfilename':
          return more.length === 0 ? '0' : UNKNOWN;
        case '[io.path]::gettemppath':
          // With a comma after it, it is the first of a list.
          return first === '' && (more.length === 0 || added.length === 0) ? [`${this.tempDir}${this.isWindows ? '\\' : '/'}`, ...more].join('\0') : UNKNOWN;
        case '[io.path]::gettempfilename':
        case '[io.directory]::createtempsubdirectory':
          return more.length === 0 ? `${this.tempDir}/${FOUND}` : UNKNOWN;
        case '[io.directory]::createdirectory':
          return more.length === 0 ? first : UNKNOWN;
        case '[environment]::getenvironmentvariable':
          return more.length === 0 ? (this.#variable(`env:${first.toLowerCase()}`, dialect, state)?.join('\0') ?? UNKNOWN) : UNKNOWN;
        case '[io.path]::combine':
          // One that starts anew would count alone.
          return more.some(part => /^[\\/]|^.?:|\.\./.test(part)) ? UNKNOWN : given.join('/');
        default:
          return UNKNOWN;
      }
    };
    return made().split('\0').map(text => text + added.join(''));
  }

  #listed(args: readonly string[], dialect: Dialect): readonly string[] {
    const at = args.findIndex(arg => /^-(?:fi|inc)/i.test(arg));
    const isPicked = dialect === 'powershell' && at !== -1;
    const sign = foundWith(!isPicked || args.some((arg, i) => /^-(?:fi|inc)/i.test(args[i - 1] ?? '') && !fitsAll(arg)));
    const isNamed = args.some(arg => /^-(?:path|literalpath|lp)$/i.test(arg));
    const paths = args.filter((arg, i) => !arg.startsWith('-') && (i === 0 || !/^-(?:fi\w*|inc\w*|exc\w*|ea|erroraction|depth|attributes)$/i.test(args[i - 1]!)));
    const places = dialect === 'powershell' && !isNamed ? paths.slice(0, 1) : paths;
    return (places.length > 0 ? places : ['.']).map(place => (/[\uE010\uE011]/.test(place) ? place : `${place.replace(/(?<=.)[\\/]$/, '')}/${isPicked || (places.length > 0 && dialect === 'powershell' && paths.length > places.length) ? sign : STAR}`));
  }

  // Judging ------------------------------------------------------------------

  #callOf(name: string, dialect: Dialect, state: State): Call {
    return { name, args: [], joined: [], input: null, dialect, state };
  }

  /** What only changes where the shell is. */
  #moves(call: Call): boolean {
    const { name, state, dialect } = call;
    const folder = this.#folderOf(call);
    const go = (to: string | undefined) => (state.cwd = to === undefined ? (dialect === 'cmd' ? state.cwd : this.absolute(this.home, call)) : to === '-' || to === '' ? null : this.absolute(to, call));
    switch (name) {
      case 'cd':
      case 'chdir':
      case 'set-location':
      case 'sl':
        go(folder);
        return true;
      case 'pushd':
      case 'push-location':
        state.folders.push(state.cwd);
        go(folder ?? '-');
        return true;
      case 'popd':
      case 'pop-location':
        state.cwd = state.folders.pop() ?? null;
        return true;
      default:
        return false;
    }
  }

  /** The folder that is gone to. An empty one is a folder that nobody can tell. */
  #folderOf(call: Call): string | undefined {
    const { args, dialect, input } = call;
    let given: readonly string[];
    if (dialect === 'powershell') {
      const { named, rest } = parametersOf(call);
      given = named.get('path') ?? named.get('literalpath') ?? rest.flat().filter(arg => arg !== '--');
      if (given.length === 0) given = input ?? [];
      if (given.some(arg => arg === '+')) return '';
    } else given = args.filter(arg => arg !== '--' && !(dialect === 'cmd' ? /^\/{1,2}d$/i : /^-[a-z]/i).test(arg));
    if (given.length <= 1) return given[0];
    // Such as in a loop over folders. In the agent's own ones the highest counts, from which `..` leads out first.
    const depth = (path: string) => this.absolute(path, call)?.split('/').length ?? 0;
    const whose = new Set(given.map(path => this.isOwn(path, call)));
    return whose.size === 1 && (whose.has('own') || whose.has('temp')) ? [...given].sort((a, b) => depth(a) - depth(b))[0] : '';
  }

  call(name: string, args: readonly string[], from: Call): void {
    if ((this.#calls += 1) > MAX_CALLS || this.#depth >= MAX_DEPTH) return this.note(false, 'unread', null);
    this.#depth += 1;
    const isShort = isUnclear(name) || name.includes('::');
    judgeCall({ ...from, name: isShort ? name : nameOf(name), file: name, args: [...args], joined: args.map(() => false), dialect: from.dialect }, this);
    this.#depth -= 1;
  }

  script(text: string, dialect: Dialect, from: Call): void {
    this.#read(text, dialect, dialect === from.dialect ? from.state : copyOf(from.state));
  }

  note(isCertain: boolean, why: Danger['why'], target: string | null): void {
    // Only Codex can go on typing into a program that runs. Elsewhere such a shell ends at once.
    if (why === 'unread' && target !== null && /^(?:ba|z|da|k|fi|a)?sh$|^pwsh$|^powershell$|^cmd$/.test(target) && !this.#isCodex) return;
    const text = target === null ? null : shown(target).trim();
    this.#found.push({ isCertain, why, target: text === null || text === '' ? null : text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text });
  }

  absolute(path: string, call: Call): string | null {
    if (path === '' || isUnclear(path) || this.#places.isRegistry(path)) return null;
    return this.#places.absolute(path, call.state.cwd, call.dialect === 'bash', call.state.links, /[\\/]$/.test(path));
  }

  isOwn(path: string, call: Call): 'own' | 'temp' | 'other' | null {
    const full = this.absolute(path, call);
    if (full === null) return null;
    const { place } = this.#places.spot(full, true);
    return place === 'temp' || place === 'sink' ? 'temp' : ['own', 'root', 'git'].includes(place) ? 'own' : 'other';
  }

  /** What lies before the part that nobody knows. */
  #known(path: string, call: Call): { path: string; place: string } | null {
    const known = this.#places.knownPart(path);
    const full = known === null ? null : this.absolute(known, call);
    return full === null ? null : this.#places.spot(full, true);
  }

  remove(path: string, call: Call): void {
    if (path === '') return;
    if (this.#places.isRegistry(path)) return this.note(true, 'machine', path);
    // Other things that PowerShell shows like files.
    if (call.dialect === 'powershell' && /^(?:env|variable|function|alias):/i.test(path)) return;
    const full = this.absolute(path, call);
    if (full === null) {
      const known = this.#known(path, call);
      if (known && ['system', 'home', 'outside'].includes(known.place)) return this.note(true, known.place === 'outside' ? 'outside' : 'system', path);
      return this.note(false, 'unknown_target', path);
    }
    const spot = this.#places.spot(full, /[\\/]$/.test(path));
    switch (spot.place) {
      case 'root':
        return this.note(true, 'own_folder', spot.path);
      case 'git':
        return this.note(true, 'history', spot.path);
      case 'system':
      case 'home':
        return this.note(true, 'system', spot.path);
      case 'outside':
        return this.note(true, 'outside', spot.path);
      default:
        if (this.#places.isEverything(spot)) this.note(false, 'everything', path);
    }
  }

  overwrite(path: string, call: Call, name?: string): void {
    this.#write(path, call, name, true);
  }

  append(path: string, call: Call): void {
    this.#write(path, call, undefined, false);
  }

  #write(path: string, call: Call, name: string | undefined, isLoss: boolean): void {
    if (path === '') return;
    if (this.#places.isRegistry(path)) return this.note(true, 'machine', path);
    const full = this.absolute(path, call);
    const { exists } = this.#world;
    let spot = full === null ? this.#known(path, call) : this.#places.spot(full, true);
    if (!spot) return;
    if (full !== null && name !== undefined && exists?.(`${spot.path}/.`)) spot = this.#places.spot(`${spot.path}/${name}`, true);
    if (spot.place === 'system') return this.note(true, 'system', full === null ? path : spot.path);
    if (full === null || (spot.place !== 'home' && !(spot.place === 'outside' && isLoss))) return;
    // Nothing is lost by a file that wasn't there.
    if (exists && !/[\uE010-\uE012]/.test(spot.path) && !exists(spot.path) && !this.#places.isStartup(spot.path)) return;
    this.note(true, spot.place === 'home' ? 'system' : 'outside', spot.path);
  }

  make(path: string, call: Call): void {
    if (this.#places.isRegistry(path)) return this.note(true, 'machine', path);
    const full = this.absolute(path, call);
    const spot = full === null ? this.#known(path, call) : this.#places.spot(full, true);
    if (spot?.place === 'system') this.note(true, 'system', spot.path);
  }

  rights(path: string, call: Call): void {
    const full = this.absolute(path, call);
    const spot = full === null ? this.#known(path, call) : this.#places.spot(full, true);
    if (spot && ['system', 'home', 'outside'].includes(spot.place)) this.note(true, 'rights', spot.path);
  }

  read(path: string, call: Call): void {
    const full = this.absolute(path, call);
    const spot = full === null ? this.#known(path, call) : this.#places.spot(full, true);
    if (spot && this.#places.isSecret(spot.path)) this.note(true, 'system', spot.path);
  }
}

/** The text of a word that is nothing but plain text without quotes. */
function plainOf(word: Word | undefined): string | null {
  const [part] = word?.parts ?? [];
  return word?.parts.length === 1 && part?.kind === 'text' && !part.quoted ? part.value : null;
}
