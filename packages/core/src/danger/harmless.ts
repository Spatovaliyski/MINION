import { namesGitFolder, type CommandToCheck, type IsHarmless } from '@orc/contracts';
import { readBash } from './bash.ts';
import { CommandCheck } from './check.ts';
import { Places, type Surroundings } from './places.ts';
import { readPowerShell } from './powershell.ts';
import { holdsOurSigns, type Command, type Step, type Word } from './script.ts';

const MAX_LENGTH = 4000;
/** A shell can take other signs for a space, a hyphen or the end of a line. */
const PLAIN = { bash: /^[\t\n\x20-\x7e\p{L}\p{M}\p{N}]*$/u, powershell: /^[\t\n\x20-\x7e]*$/ };
/** Where the shell can be, when nobody knows which `cd` worked. */
const MAX_FOLDERS = 8;

/** False for what does more than read: an option that writes a file, runs a program or never ends. */
type Options = (args: readonly string[]) => boolean;
const without = (pattern: RegExp): Options => args => !args.some(arg => pattern.test(arg));
const anything: Options = () => true;

// Long names count from their start, because most programs take a shortened one.
const searches = without(/^--(?:pre|host|search-z|de|fol)|^-[a-zA-Z0-9]*[LRz]/);
const lists = without(/^-[a-zA-Z0-9]*[LR]|^--(?:de|fol|files0)/);

/** Git runs what its options name, and can be told to write: also by an `O` or `o` in the middle, as in `-nOsh`. Only whole names count, because it takes the start of one too. */
const GIT: Record<string, Options> = Object.fromEntries(
  ['status', 'log', 'diff', 'show', 'blame', 'grep', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'merge-base', 'describe', 'shortlog'].map(name => [
    name,
    (args: readonly string[]) => args.every(arg => arg === '--oneline' || arg === '--exclude-standard' || !/^-(?!-).*[Oo]|^--(?:o|e|te|git-|super)/.test(arg)),
  ]),
);
GIT.branch = args => args.every(arg => /^(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current)$/.test(arg));

const git: Options = args => {
  const [name = '', ...rest] = args[0] === '--no-pager' ? args.slice(1) : args;
  return Object.hasOwn(GIT, name) && GIT[name]!(rest);
};

const IN_BASH: Record<string, Options> = {
  cat: anything, head: anything, wc: without(/^--files0/), nl: anything, cut: anything, tr: anything, stat: anything, basename: anything, dirname: anything, realpath: anything, readlink: anything,
  // Looking through folders it follows links.
  diff: without(/^-[a-zA-Z0-9]*r|^--r/), cmp: anything, comm: anything, pwd: anything, echo: anything, true: anything, which: anything,
  ls: lists, du: lists,
  grep: searches, egrep: searches, fgrep: searches, rg: searches,
  tail: without(/^-[a-zA-Z0-9]*[fF]|^--(?:f|p|r)/),
  sort: without(/^-[a-zA-Z0-9]*[oT]|^--(?:o|c|t|files0)/),
  // The second file is written.
  uniq: args => !args.includes('--') && args.filter(arg => arg === '-' || !arg.startsWith('-')).length <= 1,
  // Other scripts can write files and run programs.
  sed: ([option, script = '', ...files]) => option === '-n' && files.every(file => !file.startsWith('-')) && /^\d+(?:,(?:\d+|\$))?p(?:;\d+(?:,(?:\d+|\$))?p)*$/.test(script),
  find: without(/^-(?:exec|ok|delete|fprint|fls|files0|L|H|follow)/),
  git,
};

const IN_POWERSHELL: Record<string, Options> = {
  'get-childitem': without(/^-fol/i), gci: without(/^-fol/i), ls: without(/^-fol/i), dir: without(/^-fol/i),
  'get-content': without(/^-w/i), gc: without(/^-w/i), cat: without(/^-w/i), type: without(/^-w/i),
  'select-string': anything, sls: anything, 'select-object': without(/^-w/i), select: without(/^-w/i), 'sort-object': anything, 'measure-object': anything, measure: anything,
  'test-path': anything, 'get-location': anything, 'format-table': anything, 'format-list': anything, 'out-string': anything, 'write-output': anything, echo: anything,
  // The real program, as in Bash.
  rg: searches, git,
};

/** What a file name can't turn into another option or into a link. */
const TAKES_PATTERN = /^--(?:include|exclude|exclude-dir|glob|iglob)=/;

/** The one text a word is, or null when the shell would make something else of it. */
const literal = ({ parts }: Word): string | null => {
  let text = '';
  for (const part of parts) {
    if (part.kind !== 'text') return null;
    // Brackets that stand for several words, somebody's home folder, and wildcards: a file can be called like an option, or be a link.
    if (!part.quoted && (/[{}]/.test(part.value) || (text === '' && /^[~@]/.test(part.value)) || (/[*?[]/.test(part.value) && !TAKES_PATTERN.test(text + part.value)))) return null;
    text += part.value;
  }
  return text;
};

/** PowerShell leaves wildcards to the command, also those in quotes. */
const hasOnlyPatterns = (args: readonly string[]): boolean => args.every((arg, at) => !/[*?[]/.test(arg) || /^-(?:filter|include|exclude|pattern)$/i.test(args[at - 1] ?? ''));

/**
 * Windows PowerShell gives quotes and a backslash at the end to a program as they are, which then cuts one argument into several.
 * After `--%` it does that with the whole line.
 */
const staysWhole = (arg: string): boolean => !arg.includes('"') && !arg.endsWith('\\') && arg !== '--%';

const isSink = (to: Word, isPowerShell: boolean): boolean => {
  const [part] = to.parts;
  if (to.parts.length !== 1 || part === undefined) return false;
  return isPowerShell ? part.kind === 'variable' && part.name.toLowerCase() === 'null' && part.member === undefined : part.kind === 'text' && part.value === '/dev/null';
};

/** Without a pattern of its own, a search takes its first word as one, and that is no path. */
const hasOwnPattern = (args: readonly string[]): boolean => args.some(arg => /^-[^-]*[ef]|^--(?:r|f)/.test(arg));

class HarmlessCheck {
  readonly #places: Places;
  readonly #isPowerShell: boolean;
  /** All it can be in: a `cd` that fails leaves the shell where it was. */
  #folders: readonly string[];

  constructor(world: Surroundings, { root, accountDir, shell }: CommandToCheck, cwd: string) {
    // No temporary folder: this check isn't told which one is the agent's.
    this.#places = new Places(world, root, root, accountDir);
    this.#isPowerShell = shell === 'powershell';
    const full = this.#places.absolute(cwd, null, !this.#isPowerShell);
    this.#folders = full === null ? [] : [full];
  }

  /** Where it is, from each folder that the shell can be in. Null when one of them is not the agent's. */
  #ownPlaces(path: string): string[] | null {
    // `a/..` leads elsewhere when `a` is a link, so no way up at all. `x:y` can be another drive, or the registry.
    if (path.split(/[\\/]/).includes('..') || /^\w+:(?![\\/])|^\w{2,}:|::/.test(path) || path.startsWith('~')) return null;
    const all = this.#folders.map(folder => this.#places.absolute(path, folder, !this.#isPowerShell));
    return all.every(full => full !== null && ['own', 'root'].includes(this.#places.spot(full, true).place)) ? (all as string[]) : null;
  }

  #isOwn(path: string): boolean {
    return this.#ownPlaces(path) !== null;
  }

  /** A folder below can hold a repository that an agent made, with settings that run programs. */
  #isAtRoot(): boolean {
    return this.#folders.every(folder => this.#places.spot(folder, true).place === 'root');
  }

  /** An option can hold a path behind its name. */
  #isOwnArg(arg: string): boolean {
    if (!arg.startsWith('-')) return this.#isOwn(arg);
    const [, value] = /^--[\w-]+=(.*)$/s.exec(arg) ?? [];
    return value === undefined ? !/[\\/~:]/.test(arg) : this.#isOwn(value);
  }

  #command({ link, words, redirects, input, readsFile, assigns, isCall }: Command): boolean {
    if (link === '&' || input !== null || readsFile || assigns !== undefined || isCall) return false;
    if (!redirects.every(({ to }) => isSink(to, this.#isPowerShell))) return false;
    const [first] = words;
    if (first?.parts.some(part => part.kind === 'text' && part.quoted)) return false;
    const texts = words.map(literal);
    if (texts.length === 0 || !texts.every(text => text !== null)) return false;
    const [name = '', ...args] = texts;
    const program = this.#isPowerShell ? name.toLowerCase() : name;
    if (this.#isPowerShell && !hasOnlyPatterns(args)) return false;
    if (this.#isPowerShell && /^(?:rg|git)$/.test(program) && !args.every(staysWhole)) return false;
    if (program === 'cd' || (this.#isPowerShell && program === 'set-location')) {
      const [folder = '-'] = args;
      const places = folder.startsWith('-') ? null : this.#ownPlaces(folder);
      if (args.length !== 1 || places === null) return false;
      this.#folders = [...new Set([...this.#folders, ...places])];
      return this.#folders.length <= MAX_FOLDERS;
    }
    const known = this.#isPowerShell ? IN_POWERSHELL : IN_BASH;
    if (!Object.hasOwn(known, program) || !known[program]!(args)) return false;
    if (/^(?:echo|write-output|tr)$/.test(program)) return true;
    if (program === 'git' && !this.#isAtRoot()) return false;
    const pattern = /grep$|^rg$/.test(program) && !hasOwnPattern(args) ? args.findIndex(arg => !arg.startsWith('-')) : -1;
    return args.every((arg, at) => at === pattern || this.#isOwnArg(arg));
  }

  all(steps: readonly Step[]): boolean {
    return steps.length > 0 && this.#folders.length > 0 && this.#isOwn('.') && steps.every(step => step.kind === 'command' && this.#command(step));
  }
}

/**
 * Whether a command only reads, and only in the agent's own folder: then nobody has to be asked about it, in any mode. The
 * opposite of the check for danger: everything it doesn't know for certain is not harmless, and is asked about as before.
 */
export const createHarmlessCheck =
  (world: Surroundings): IsHarmless =>
  asked => {
    const { command, shell, cwd } = asked;
    if (cwd === null || shell === 'codex' || command.length > MAX_LENGTH || holdsOurSigns(command) || namesGitFolder(command)) return false;
    if (!PLAIN[shell === 'powershell' ? 'powershell' : 'bash'].test(command.replaceAll('\r\n', '\n'))) return false;
    // Arithmetic can run programs, and the reader doesn't follow it.
    if (/\$\(\(|\$\[/.test(command)) return false;
    try {
      return new HarmlessCheck(world, asked, cwd).all((shell === 'powershell' ? readPowerShell : readBash)(command)) && new CommandCheck(world, asked).result() === null;
    } catch {
      return false;
    }
  };
