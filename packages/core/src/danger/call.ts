import type { Danger } from '@orc/contracts';
import type { Dialect } from './words.ts';

/** What a command line has changed so far for what comes after it. */
export interface State {
  /** Null once nobody can say. */
  cwd: string | null;
  variables: Map<string, readonly string[]>;
  /** Links this command line makes itself, from their place to what they lead to. */
  links: Map<string, string>;
  /** Files it has downloaded. */
  fetched: Set<string>;
  /** Of `pushd`. */
  folders: (string | null)[];
  /** Of `trap`: runs at the end, with the variables as they are then. */
  later: string[];
}

/** One program with its arguments, as far as they are known. */
export interface Call {
  name: string;
  /** The name as it was given, with its folder and its ending. */
  file?: string;
  args: string[];
  /** Of the same number: belongs to the argument before it, in PowerShell. */
  joined: boolean[];
  /** What it reads: from the program before it, or written out in the command line. Null for nothing. */
  input: readonly string[] | null;
  /** FETCHED or DECODED: what that was made from, although something in between has changed it. */
  mark?: string | undefined;
  dialect: Dialect;
  state: State;
}

/** What a program can do to the computer. Each looks at whose place it is, and notes when it is too much. */
export interface Judge {
  isWindows: boolean;
  isDirect: boolean;
  home: string;
  root: string;
  tempDir: string;
  note(isCertain: boolean, why: Danger['why'], target: string | null): void;
  /** Deletes, empties or moves it away. */
  remove(path: string, call: Call): void;
  /** `name`: what it is called in there, when `path` is a folder. */
  overwrite(path: string, call: Call, name?: string): void;
  append(path: string, call: Call): void;
  /** Something new, which only matters where nothing may change. */
  make(path: string, call: Call): void;
  rights(path: string, call: Call): void;
  /** Matters only for sign-ins and the data of MINION. */
  read(path: string, call: Call): void;
  /** What a file made by `<(…)` holds. Null for any other file. */
  fed(file: string): readonly string[] | null;
  /** Whether it is in the agent's own folder or in its temporary one. Null when nobody can say. */
  isOwn(path: string, call: Call): 'own' | 'temp' | 'other' | null;
  absolute(path: string, call: Call): string | null;
  call(name: string, args: readonly string[], from: Call): void;
  /** A command line in another one. */
  script(text: string, dialect: Dialect, from: Call): void;
}

export interface Options {
  /** Single letters and long names, without dashes. */
  has: Set<string>;
  /** The same in their order, each as often as it was given. */
  all: string[];
  values: Map<string, string>;
  rest: string[];
}

/** Whether only a trial was asked for. The last word on it counts. */
export const isDryRun = ({ all, values }: Options, letter?: string): boolean => {
  const last = all.filter(name => name === letter || (name.length > 2 && ['dry-run', 'no-dry-run'].some(full => full.startsWith(name)))).at(-1);
  return last !== undefined && !last.startsWith('no-') && values.get(last) !== 'false';
};

/** Of most programs outside Windows. `valued`: the letters and long names that take a value. */
export const optionsOf = (args: readonly string[], valued: { letters?: string; names?: readonly string[] } = {}): Options => {
  const { letters = '', names = [] } = valued;
  const found: Options = { has: new Set(), all: [], values: new Map(), rest: [] };
  const add = (name: string) => {
    found.has.add(name);
    found.all.push(name);
  };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === '--') {
      found.rest.push(...args.slice(at + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const [name = '', ...value] = arg.slice(2).split('=');
      add(name);
      if (value.length > 0) found.values.set(name, value.join('='));
      else if (names.includes(name) && at + 1 < args.length) found.values.set(name, args[(at += 1)]!);
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i += 1) {
        const letter = arg[i]!;
        add(letter);
        if (!letters.includes(letter)) continue;
        const value = arg.slice(i + 1) || args[(at += 1)];
        if (value !== undefined) found.values.set(letter, value);
        break;
      }
    } else found.rest.push(arg);
  }
  return found;
};

/** Cuts a text at its spaces, but not in quotes. */
export const splitWords = (text: string): string[] => (text.match(/(?:"[^"]*"|'[^']*'|[^\s"']|["'])+/g) ?? []).map(word => word.replace(/"([^"]*)"|'([^']*)'/g, (_, double?: string, single?: string) => double ?? single ?? ''));

/** Of cmd.exe and its programs, where `/s/q` can stand in one piece. */
export const switchesOf = (args: readonly string[]): { has: Set<string>; rest: string[] } => {
  const has = new Set<string>();
  const rest: string[] = [];
  for (const arg of args) {
    // Git Bash turns `/x` into a path, so people write `//x` there.
    if (/^(?:\/{1,2}[a-z?-]+(?::[^/]*)?)+$/i.test(arg)) for (const each of arg.split('/').filter(Boolean)) has.add(each.toLowerCase());
    else rest.push(arg);
  }
  return { has, rest };
};

/** Parameters of PowerShell that take a value. Any other one counts as a switch, so that no path is lost. */
const VALUED = [
  'path', 'literalpath', 'pspath', 'filter', 'include', 'exclude', 'destination', 'destinationpath', 'value', 'filepath', 'encoding', 'erroraction', 'warningaction', 'errorvariable', 'outvariable',
  'credential', 'itemtype', 'type', 'target', 'name', 'id', 'inputobject', 'argumentlist', 'workingdirectory', 'newname', 'depth', 'width', 'uri', 'outfile', 'method', 'headers', 'body', 'property',
  'expandproperty', 'first', 'last', 'skip', 'scriptblock', 'windowstyle', 'childpath', 'additionalchildpath', 'processname', 'aclobject', 'timeoutsec', 'useragent', 'stackname',
];
const SHORT: Record<string, string> = { ea: 'erroraction', wa: 'warningaction', ov: 'outvariable', ev: 'errorvariable', lp: 'literalpath', pspath: 'literalpath', args: 'argumentlist' };

export interface Parameters {
  named: Map<string, string[]>;
  has: Set<string>;
  /** Each with what was joined to it by commas. */
  rest: string[][];
}

export const parametersOf = ({ args, joined }: Pick<Call, 'args' | 'joined'>): Parameters => {
  const found: Parameters = { named: new Map(), has: new Set(), rest: [] };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    const [, given, value] = /^[-\u2013-\u2015]([a-z]\w*)(?::(.*))?$/is.exec(arg) ?? [];
    const takeJoined = (): string[] => {
      const more: string[] = [];
      while (at + 1 < args.length && joined[at + 1]) more.push(args[(at += 1)]!);
      return more;
    };
    if (given === undefined || joined[at]) {
      found.rest.push([arg, ...takeJoined()]);
      continue;
    }
    const name = given.toLowerCase();
    const full = SHORT[name] ?? VALUED.find(each => each === name) ?? VALUED.find(each => each.startsWith(name));
    if (full === undefined) found.has.add(name);
    else if (value) found.named.set(full, [value, ...takeJoined()]);
    else if (at + 1 < args.length) found.named.set(full, [args[(at += 1)]!, ...takeJoined()]);
  }
  return found;
};
