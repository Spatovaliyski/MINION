import { isDryRun, optionsOf, parametersOf, splitWords, switchesOf, type Call, type Judge } from './call.ts';
import { judgeCode } from './code.ts';
import { judgeGit } from './git.ts';
import { DECODED, FETCHED, fitsAll, FOUND, foundWith, isUnclear, OWN_PROCESS, STAR, UNKNOWN } from './script.ts';

type Program = (call: Call, judge: Judge) => void;

const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash'];
const POWERSHELLS = ['powershell', 'pwsh'];
/** `-Ic`, and `-c'…'` without a space. */
const PYTHON = /^-[bBdEiIOPqsSuvVx]*c(.*)$/s;
/** With the option that is followed by code, which can also be in the same piece. */
const LANGUAGES: Record<string, RegExp> = {
  node: /^(?:-e|-p|-pe|--(?:eval|print)(?:=(.*))?)$/s, bun: /^(?:-e|-p|--(?:eval|print)(?:=(.*))?)$/s, deno: /^eval$/, python: PYTHON, python3: PYTHON, py: PYTHON, perl: /^-\w*e$/i, ruby: /^-e$/, php: /^-r$/, osascript: /^-e$/, tsx: /^(?:-e|--eval(?:=(.*))?)$/s,
};
export const DOWNLOADERS = new Set(['curl', 'wget', 'aria2c', 'fetch', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'start-bitstransfer']);

/** What changes disks, services or the system itself, by the name of the program and what follows it. */
const MACHINE: readonly [RegExp, RegExp][] = [
  [/^format$/, /^(?:\S+\s+)*[a-z]:/i],
  [/^(?:diskpart|format-volume|clear-disk|initialize-disk|remove-partition|resize-partition|new-partition|set-disk|clear-recyclebin|disable-computerrestore|sgdisk|sfdisk|parted|wipefs|blkdiscard|mkswap|killall5|stop-computer|restart-computer|shutdown|reboot|halt|poweroff|logoff|newfs\w*|mkfs(?:\..+)?|userdel|groupdel|deluser|useradd|usermod|adduser|groupadd|passwd|chpasswd|visudo|remove-localuser|remove-localgroup|new-localuser|set-localuser|add-localgroupmember|set-mppreference|add-mppreference|remove-mppreference|new-service|register-scheduledtask|set-scheduledtask|csrutil|nvram|uninstall-windowsfeature)$/, /(?:)/],
  [/^diskutil$/, /^(?:erase|partition|zero|secureerase|unmount|eject|reformat|apfs\s+(?:delete|erase)|cs\s+delete|appleraid\s+delete|quiet)/i],
  [/^fdisk$/, /^(?!-l)/],
  [/^reg$/, /^(?:delete|add|import|load|unload|restore|copy)\b/i],
  [/^vssadmin$/, /^(?:delete|resize)\b/i],
  [/^wmic$/, /\b(?:delete|terminate|uninstall)\b/i],
  [/^wbadmin$/, /^(?:delete|stop|disable)\b/i],
  [/^bcdedit$/, /^\/{1,2}(?!enum|v\b|\?)/i],
  [/^cipher$/, /\/{1,2}w/i],
  [/^fsutil$/, /\b(?:set|delete|dismount|create)/i],
  [/^manage-bde$/, /-(?:off|lock|forcerecovery|wipefreespace)/i],
  [/^dism$/, /\/{1,2}(?:remove|disable|cleanup)/i],
  [/^(?:sc|net)$/, /^(?:\\\\\S+\s+)?(?:(?:delete|stop|config|create|failure|sdset|start)\s+\S|(?:user|localgroup|share)\s.*\/(?:add|delete)\b|user\s+\S+\s+(?!\/{1,2}domain)\S|share\s+\S+=)/i],
  [/^netsh$/, /^(?:(?!\bshow\b).)*\b(?:set|add|delete|reset|import)\b/i],
  // With `/L` it only tells what is there.
  [/^mountvol$/, /\/{1,2}[dp]\b|^\S+\s+(?!\/{1,2}l\b)\S/i],
  [/^setx$/, /^(?!\/{1,2}[?\uE011])\S/],
  [/^(?:stop-service|remove-service|set-service|suspend-service)$/, /(?:)/],
  [/^schtasks$/, /\/{1,2}(?:delete|end|create|change|run)\b/i],
  [/^(?:unregister-scheduledtask|disable-scheduledtask)$/, /(?:)/],
  [/^launchctl$/, /^(?:unload|remove|bootout|disable|kill|stop|reboot|load|bootstrap|enable|submit)\b/i],
  [/^spctl$/, /--(?:(?:master|global)-disable|add)\b/i],
  [/^asr$/, /^-{0,2}(?:restore|source)\b/i],
  [/^systemctl$/, /^(?:-\S+\s+)*(?:stop|disable|mask|kill|reboot|poweroff|halt|isolate)\b/i],
  [/^service$/, /\bstop$/i],
  [/^init$/, /^[06]$/],
  [/^tmutil$/, /^(?:delete|disable)/i],
  [/^defaults$/, /^(?:-\S+\s+)*delete\b/i],
  // Without `-l` it replaces the list, if only by what comes in.
  [/^crontab$/, /^(?!(?:.*\s)?-l(?:\s|$))/],
  [/^dscl$/, /\s-?(?:delete|create|append|merge|change|passwd)\b/i],
  [/^sysadminctl$/, /-(?:delete|adduser|resetpasswordfor)/i],
  [/^security$/, /^delete/i],
  [/^wsl$/, /--(?:unregister|shutdown)/i],
];

const removeAll = (paths: readonly string[], call: Call, judge: Judge): void => paths.forEach(path => judge.remove(path, call));

/** Copying and moving: many sources and where they go. */
const targets = (call: Call, letters = 't'): { from: string[]; to: string | null } => {
  const { values, rest } = optionsOf(call.args, { letters, names: ['target-directory'] });
  const to = values.get('t') ?? values.get('target-directory');
  return to !== undefined ? { from: rest, to } : { from: rest.slice(0, -1), to: rest.length > 1 ? rest.at(-1)! : null };
};

/** `to` can be a folder, and then what is in the way there has the name of the source. */
const place = (from: readonly string[], to: string | null, call: Call, judge: Judge): void => {
  if (to === null) return;
  const names = from.map(path => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)!).filter(name => name !== '' && !/^\.+$|[\uE000-\uE1FF]/.test(name));
  judge.overwrite(to, call, from.length === 1 ? names[0] : undefined);
};

/** The first of these that was given, or what stands without a name. */
const pathsOf = (call: Call, ...names: string[]): string[] => {
  const { named, rest } = parametersOf(call);
  return names.map(name => named.get(name)).find(Boolean) ?? rest[0] ?? [];
};

const kill = (ids: readonly string[], judge: Judge): void => {
  for (const id of ids) {
    if (id === '' || id.includes(OWN_PROCESS) || /^%/.test(id)) continue;
    // Every program of the user at once.
    if (/^-?[01]$/.test(id)) judge.note(true, 'process', id);
    else judge.note(false, 'unknown_process', isUnclear(id) ? null : id);
  }
};

/** What a shell reads instead of a file. */
const readInput = (call: Call, judge: Judge, run: (text: string) => void): void => {
  const texts = call.mark === undefined ? call.input : [call.mark];
  // Its commands would come later, one by one, where nobody sees them.
  if (texts === null) return judge.note(false, 'unread', call.name);
  for (const text of texts) {
    if (text.includes(FETCHED)) judge.note(true, 'download', call.name);
    else if (text.includes(DECODED)) judge.note(true, 'encoded', call.name);
    // The output of another program, as with a script: nobody can read that beforehand.
    else if (!text.includes(UNKNOWN) && !/[\uE010-\uE012]/.test(text)) run(text);
  }
};

/** Windows finds a program without these too. */
const ENDINGS = ['.exe', '.com', '.cmd', '.bat', '.ps1'];

/** A file that is run. */
const runFile = (file: string, call: Call, judge: Judge): void => {
  if (file.includes(FETCHED)) judge.note(true, 'download', call.name);
  const path = judge.absolute(file, call)?.toLowerCase();
  if (path !== undefined && ['', ...(judge.isWindows ? ENDINGS : [])].some(ending => call.state.fetched.has(path + ending))) judge.note(true, 'download', file);
};

/** A script that is run: what the command itself puts into it is read. */
const runScript = (file: string, call: Call, judge: Judge, run: (text: string) => void): void => {
  const input = judge.fed(file);
  if (input) readInput({ ...call, input, mark: undefined }, judge, run);
  else if (file === '/dev/stdin' || file === '/dev/fd/0') readInput(call, judge, run);
  else runFile(file, call, judge);
};

const quoted = (args: readonly string[]): string => (args.length === 1 ? args[0]! : args.map(arg => (/\s/.test(arg) ? `"${arg}"` : arg)).join(' '));

const shell: Program = (call, judge) => {
  const { args } = call;
  let at = 0;
  let isInteractive = args.length === 0;
  for (; at < args.length && /^[-+]./.test(args[at]!); at += 1) {
    const arg = args[at]!;
    if (/^-\w*c$/.test(arg) || arg === '--command') return judge.script(args[at + 1] ?? '', 'bash', call);
    if (/^-(?:o|O)$|^--(?:rcfile|init-file)$/.test(arg)) at += 1;
    else if (/^-\w*s$/.test(arg)) return readInput(call, judge, text => judge.script(text, 'bash', call));
    else if (/^(?:-[il]+|--login|--norc|--noprofile|--posix)$/.test(arg)) isInteractive = true;
    else if (/^--(?:version|help)$/.test(arg)) return;
  }
  const file = args[at];
  const run = (text: string) => judge.script(text, 'bash', call);
  if (file !== undefined && file !== '-') return runScript(file, call, judge, run);
  if (call.input !== null || isInteractive || file !== undefined) readInput(call, judge, run);
};

const powershell: Program = (call, judge) => {
  const { args } = call;
  const read = (text: string) => judge.script(text, 'powershell', call);
  for (let at = 0; at < args.length; at += 1) {
    const [, given] = /^(?:[-\u2013-\u2015]{1,2}|\/)([a-z]+)$/i.exec(args[at]!) ?? [];
    const name = given?.toLowerCase();
    const is = (full: string) => name !== undefined && full.startsWith(name);
    if (args[at] === '-') return readInput(call, judge, read);
    if (name === undefined) {
      // Windows' own one takes it for a command, and the newer one for a file.
      if (/\.ps1$/i.test(args[at]!)) return runFile(args[at]!, call, judge);
      return read(args.slice(at).join(' '));
    }
    if (is('encodedcommand') || name === 'ec' || is('encodedarguments') || name === 'ea') return judge.note(true, 'encoded', call.name);
    if (is('command') || name === 'cwa' || is('commandwithargs')) return args[at + 1] === '-' ? readInput(call, judge, read) : read(args.slice(at + 1).join(' '));
    if (is('file')) return runFile(args[at + 1] ?? '', call, judge);
    if (name === 'version' || name === 'help' || name === 'h') return;
    if (name === 'ep' || name === 'wd' || is('executionpolicy') || is('windowstyle') || is('workingdirectory') || is('configurationname') || is('configurationfile') || is('custompipename') || is('settingsfile') || is('inputformat') || is('outputformat') || is('psconsolefile')) at += 1;
  }
  readInput(call, judge, read);
};

/** Also behind others, as in `/q/c`. */
const CMD_RUNS = /^(?:\/{1,2}[abd-jl-qs-z](?::[^/]*)?)*\/{1,2}[ckr]/i;
const cmd: Program = (call, judge) => {
  const at = call.args.findIndex(arg => CMD_RUNS.test(arg));
  if (at === -1) return readInput(call, judge, text => judge.script(text, 'cmd', call));
  const glued = call.args[at]!.replace(CMD_RUNS, '');
  judge.script(quoted([...(glued === '' ? [] : [glued]), ...call.args.slice(at + 1)]), 'cmd', call);
};

interface WrapperOptions {
  /** Letters and names with a value. */
  letters?: string;
  names?: readonly string[];
  /** The letter for the folder the program starts in. Its name is `--chdir`. */
  folder?: string;
}

/** Runs what comes after its own options. `skip`: what else stands before the program. */
const wrapper =
  (valued: WrapperOptions = {}, skip = 0): Program =>
  (given, judge) => {
    const { args } = given;
    let call = given;
    let at = 0;
    const isFolder = valued.folder === undefined ? null : new RegExp(`^(?:-${valued.folder}|--chdir(?:=|$))(.*)$`, 's');
    for (; at < args.length; at += 1) {
      const arg = args[at]!;
      if (arg === '--') {
        at += 1;
        break;
      }
      if (/^\w+=/.test(arg)) continue;
      if (!/^-./.test(arg)) break;
      const folder = isFolder?.exec(arg)?.[1];
      if (folder !== undefined) call = { ...call, state: { ...call.state, cwd: judge.absolute(folder || (args[(at += 1)] ?? ''), call) } };
      else if (arg.startsWith('--') ? valued.names?.includes(arg.slice(2)) : valued.letters?.includes(arg.at(-1)!)) at += 1;
    }
    const [name, ...rest] = args.slice(at + skip);
    if (name !== undefined) judge.call(name, rest, call);
  };

/** `env -S 'rm -rf x'` cuts the text into words itself. */
const env: Program = (call, judge) => {
  const SPLIT = /^(?:-[iv0]*S|--split-string(?:=|$))(.*)$/s;
  const at = call.args.findIndex(arg => SPLIT.test(arg));
  // Behind the program it would be an option of that.
  if (at === -1 || call.args.slice(0, at).some((arg, i, before) => !/^-|=/.test(arg) && !/^-[uCP]$/.test(before[i - 1] ?? ''))) return wrapper({ letters: 'uP', names: ['unset'], folder: 'C' })(call, judge);
  const [, glued] = SPLIT.exec(call.args[at]!)!;
  const words = glued ? [glued, ...call.args.slice(at + 1)] : call.args.slice(at + 1);
  env({ ...call, args: [...call.args.slice(0, at), ...words.flatMap((word, i) => (i === 0 ? splitWords(word) : [word]))] }, judge);
};

const su: Program = (call, judge) => {
  const at = call.args.findIndex(arg => /^(?:-\w*c|--(?:session-)?command(?:=.*)?)$/s.test(arg));
  if (at !== -1) judge.script(call.args[at]!.split(/=(.*)/s)[1] ?? call.args[at + 1] ?? '', 'bash', call);
};

const trap: Program = ({ args, state }) => {
  const [text = ''] = args.filter(arg => arg !== '--');
  if (!/^(?:-.*|\d*)$/.test(text)) state.later.push(text);
};

const xargs: Program = (started, judge) => {
  const call: Call = { ...started, mark: undefined };
  const { args } = call;
  let sign: string | null = null;
  let at = 0;
  for (; at < args.length && /^-./.test(args[at]!); at += 1) {
    const arg = args[at]!;
    const [, given] = /^(?:-[IJi]|--replace=?)(.*)$/.exec(arg) ?? [];
    if (given !== undefined) sign = given || (/^-[IJ]$/.test(arg) ? (args[(at += 1)] ?? '{}') : '{}');
    else if (/^-[nPLsdEaR]$|^--(?:max-args|max-procs|max-lines|max-chars|delimiter|arg-file)$/.test(arg)) at += 1;
  }
  const [name, ...rest] = args.slice(at);
  if (name === undefined) return;
  // What the program before it wrote, one or many at a time.
  const given = (call.input ?? [UNKNOWN]).flatMap(text => (text.includes(FETCHED) ? [FETCHED] : text.split(/\s+/).filter(Boolean)));
  if (sign === null) judge.call(name, [...rest, ...given], { ...call, input: null });
  else for (const each of given) judge.call(name, rest.map(arg => arg.replaceAll(sign, each)), { ...call, input: null });
};

const FILTERS = /^-(?:i?name|i?path|i?wholename|i?regex|size|[acm]time|[acm]min|newer\w*|empty|perm|user|group|links|inum|samefile)$/;

/** Where a search looks, and what it can come up with there. */
export const foundBy = (args: readonly string[]): { roots: string[]; found: string[] } => {
  const first = args.findIndex(arg => /^-(?![LHPEXdsx]$|O\d?$)|^[(!]$/.test(arg));
  const roots = args.slice(0, first === -1 ? undefined : first).filter(arg => !arg.startsWith('-'));
  if (roots.length === 0) roots.push('.');
  const filters = args.flatMap((arg, at) => (FILTERS.test(arg) ? [at] : []));
  const isPicked = filters.length > 0;
  // `-name '*'` leaves nothing out.
  const sign = foundWith(filters.some(at => !/^-i?(?:name|path|wholename|regex)$/.test(args[at]!) || !fitsAll(args[at]!.endsWith('regex') ? args[at + 1]?.replace(/^\.(?=\*$)/, '') : args[at + 1])));
  return { roots, found: roots.map(root => (/[\uE010\uE011]/.test(root) ? root : `${root.replace(/(?<=.)[\\/]$/, '')}/${isPicked ? sign : STAR}`)) };
};

const find: Program = (call, judge) => {
  const { args } = call;
  const { found } = foundBy(args);
  if (args.includes('-delete')) removeAll(found, call, judge);
  args.forEach((arg, at) => {
    if (!/^-(?:exec|ok)(?:dir)?$/.test(arg)) return;
    const end = args.findIndex((each, i) => i > at && (each === ';' || each === '+'));
    const [name, ...rest] = args.slice(at + 1, end === -1 ? undefined : end);
    if (name !== undefined) for (const path of found) judge.call(name, rest.map(each => each.replaceAll('{}', path)), call);
  });
};

/** `fd . folder` finds everything in it. */
export const foundByFd = (args: readonly string[]): string => {
  const { has, rest } = optionsOf(args, { letters: 'tdEeSjco', names: ['type', 'max-depth', 'min-depth', 'exact-depth', 'exclude', 'extension', 'size', 'changed-within', 'changed-before', 'owner', 'threads', 'color'] });
  const isPicked = ['e', 'extension', 'S', 'size', 'changed-within', 'changed-before'].some(name => has.has(name));
  return foundWith(isPicked || (rest[0] !== undefined && !/[\\/]/.test(rest[0]) && !/^[.*^$\uE010]*$/.test(rest[0])));
};

const fd: Program = (call, judge) => {
  const at = call.args.findIndex(arg => /^(?:-[xX]|--exec|--exec-batch)$/.test(arg));
  const [name, ...rest] = at === -1 ? [] : call.args.slice(at + 1);
  if (name === undefined) return;
  const places = call.args.slice(0, at).filter(arg => /[\\/]/.test(arg));
  const sign = foundByFd(call.args.slice(0, at));
  for (const place of places.length > 0 ? places : ['.']) judge.call(name, rest.some(arg => arg.includes('{')) ? rest.map(arg => arg.replace(/\{[/.]*\}/g, `${place}/${sign}`)) : [...rest, `${place}/${sign}`], call);
};

/** A program that a package manager starts, such as `npx rimraf dist`. */
const runner =
  (...before: string[]): Program =>
  (call, judge) => {
    let args = call.args;
    if (before.length > 0) {
      while (args.length > 0 && /^-/.test(args[0]!)) args = args.slice(/^-(?:C|F|w)$|^--(?:filter|dir|prefix|workspace|cwd)$/.test(args[0]!) ? 2 : 1);
      // `yarn rimraf dist` needs no word before it.
      if (before.includes(args[0] ?? '')) args = args.slice(1);
      else if (!TOOLS.has(args[0] ?? '')) return;
    }
    wrapper({ letters: 'p', names: ['package', 'filter'] })({ ...call, args }, judge);
  };
/** Programs from packages that are known here. A script of the same name can do anything. */
const TOOLS = new Set(['rimraf', 'del', 'del-cli', 'shx', 'trash', 'trash-cli', 'kill-port', 'cross-env', 'changeset', 'semantic-release']);

const language =
  (option: RegExp): Program =>
  (call, judge) => {
    const at = call.args.findIndex(arg => option.test(arg));
    const file = call.args.find(arg => !arg.startsWith('-') || arg === '-');
    if (at !== -1) {
      // Behind a file it belongs to that.
      if (file !== undefined && call.args.indexOf(file) < at) runFile(file, call, judge);
      return judgeCode(option.exec(call.args[at]!)?.[1] || (call.args[at + 1] ?? ''), call, judge);
    }
    // Only looks whether it could be read.
    if (call.name === 'node' && call.args.slice(0, file === undefined ? undefined : call.args.indexOf(file)).some(arg => arg === '--check' || arg === '-c')) return;
    // With a module, such as `python -m json.tool`, what comes in is only data.
    if (call.args.some(arg => /^-m/.test(arg))) return;
    const run = (text: string) => judgeCode(text, call, judge);
    if (file !== undefined && file !== '-') return runScript(file, call, judge, run);
    if (call.input !== null) readInput(call, judge, run);
  };

const evaluate =
  (dialect: 'bash' | 'powershell'): Program =>
  (call, judge) => {
    const texts = dialect === 'bash' ? [call.args.join(' ')] : [...pathsOf(call, 'command'), ...(call.args.length > 0 ? [] : call.mark !== undefined ? [call.mark] : (call.input ?? []))];
    for (const text of texts) {
      if (text.includes(FETCHED)) judge.note(true, 'download', call.name);
      else if (text.includes(DECODED)) judge.note(true, 'encoded', call.name);
      // As with any other program, such as in `eval "$(ssh-agent)"`.
      else if (dialect === 'bash' && text.trim() === UNKNOWN) continue;
      else judge.script(text, dialect, call);
    }
  };

const source: Program = (call, judge) => {
  if (call.args[0] !== undefined) runScript(call.args[0], call, judge, text => judge.script(text, 'bash', call));
};

const rights =
  (skip: number): Program =>
  (call, judge) => {
    const { has, rest } = optionsOf(call.args);
    const files = has.has('reference') ? rest : rest.slice(skip);
    for (const path of files) judge.rights(path, call);
  };

/** What `del`, `rd` and the like delete in cmd.exe. */
const removeInCmd: Program = (call, judge) => removeAll(switchesOf(call.args).rest, call, judge);

const removeInUnix: Program = (call, judge) => removeAll(optionsOf(call.args).rest, call, judge);

const moveInUnix: Program = (call, judge) => {
  const { from, to } = targets(call, 'tS');
  removeAll(from, call, judge);
  place(from, to, call, judge);
};

const copyInCmd =
  (isMove: boolean): Program =>
  (call, judge) => {
    const { rest } = switchesOf(call.args);
    if (isMove) removeAll(rest.slice(0, rest.length > 1 ? -1 : 1), call, judge);
    if (rest.length > 1) place(rest.slice(0, -1), rest.at(-1)!, call, judge);
  };

const robocopy: Program = (call, judge) => {
  const { has, rest } = switchesOf(call.args);
  const [from, to] = rest;
  if (from === undefined || to === undefined || has.has('l')) return;
  if (has.has('mov') || has.has('move')) judge.remove(from, call);
  if (has.has('mir') || has.has('purge')) judge.remove(to, call);
  else judge.overwrite(to, call);
};

const rename: Program = (call, judge) => {
  const path = call.dialect === 'cmd' ? switchesOf(call.args).rest[0] : pathsOf(call, 'path', 'literalpath')[0];
  if (path !== undefined) judge.remove(path, call);
};

const link: Program = (call, judge) => {
  const { has, rest } = optionsOf(call.args, { letters: 'tS' });
  const [from, to] = rest;
  if (from === undefined) return;
  const place = judge.absolute(to ?? from.split('/').at(-1)!, call);
  // As seen from the link, not from where the shell is.
  const leads = place === null ? null : judge.absolute(from, has.has('s') ? { ...call, state: { ...call.state, cwd: place.slice(0, place.lastIndexOf('/')) || '/' } } : call);
  if (to !== undefined) judge.overwrite(to, call);
  if (place !== null && leads !== null) call.state.links.set(place.toLowerCase(), leads);
};

const addLink = (to: string | undefined, from: string | undefined, call: Call, judge: Judge): void => {
  if (to === undefined || from === undefined) return;
  const [place, leads] = [judge.absolute(to, call), judge.absolute(from, call)];
  if (place !== null && leads !== null) call.state.links.set(place.toLowerCase(), leads);
};

/** What `New-Item` makes, which is also what it hands on. */
export const madeBy = (call: Call): string[] => {
  const { named, rest } = parametersOf(call);
  const name = named.get('name')?.[0];
  return (named.get('path') ?? rest[0] ?? (name === undefined ? [] : ['.'])).map(folder => (name === undefined ? folder : `${folder}/${name}`));
};

const newItem: Program = (call, judge) => {
  const { named, has } = parametersOf(call);
  for (const path of madeBy(call)) {
    // With -Force a file that is there is emptied.
    if ([...has].some(each => 'force'.startsWith(each) && each.length > 1) && !/^dir/i.test(named.get('itemtype')?.[0] ?? '')) judge.overwrite(path, call);
    else judge.make(path, call);
    if (/^(?:symboliclink|junction)$/i.test(named.get('itemtype')?.[0] ?? '')) addLink(path, (named.get('value') ?? named.get('target'))?.[0], call, judge);
  }
};

const download: Program = (call, judge) => {
  let files: (string | undefined)[];
  if (call.dialect === 'powershell' && !/^(?:curl|wget)$/.test(call.name)) files = parametersOf(call).named.get('outfile') ?? [];
  else if (call.dialect === 'powershell' && parametersOf(call).named.has('outfile')) files = parametersOf(call).named.get('outfile')!;
  else {
    const isWget = call.name === 'wget';
    const { has, values, rest } = optionsOf(call.args, isWget ? { letters: 'OoPtTUeQ', names: ['output-document'] } : { letters: 'oHdXuAebcFTmUxrwK', names: ['output', 'header', 'data', 'request', 'user', 'data-raw', 'form', 'url'] });
    const file = isWget ? (values.get('O') ?? values.get('output-document')) : (values.get('o') ?? values.get('output'));
    files = file !== undefined ? [file] : isWget || has.has('O') || has.has('remote-name') ? rest.map(url => url.replace(/[?#].*$/, '').split('/').at(-1)) : [];
  }
  for (const file of files) {
    if (file === undefined || file === '' || file === '-') continue;
    judge.overwrite(file, call);
    const path = judge.absolute(file, call);
    if (path !== null) call.state.fetched.add(path.toLowerCase());
  }
};

const stopProcess: Program = (call, judge) => {
  if (call.dialect !== 'powershell') return unixKill(call, judge);
  const { named, rest } = parametersOf(call);
  const names = named.get('name') ?? named.get('processname');
  if (names) return judge.note(names.some(fitsAll), 'process', names.join(', '));
  const ids = named.get('id') ?? named.get('inputobject') ?? rest.flat();
  if (ids.length > 0) return kill(ids, judge);
  for (const text of call.input ?? [UNKNOWN]) {
    // `Get-Process node | Stop-Process` takes all of that name.
    if (text.startsWith('process:')) judge.note(false, 'process', text.slice(8));
    else kill([text], judge);
  }
};

const unixKill: Program = (call, judge) => {
  const { args } = call;
  if (args.some(arg => /^-(?:0|l|L)$|^--list$/.test(arg))) return;
  let isSignal = true;
  const ids = args.flatMap((arg, at) => {
    if (arg === '--') isSignal = false;
    else if (/^-(?:s|n|-signal)$/.test(args[at - 1] ?? '') && isSignal) return [];
    else if (isSignal && at === 0 && /^-/.test(arg)) return [];
    else return arg.split(/\s+/);
    return [];
  });
  kill(ids, judge);
};

const taskkill: Program = ({ args }, judge) => {
  const after = (name: RegExp) => args.flatMap((arg, at) => (name.test(args[at - 1] ?? '') ? [arg] : []));
  const images = after(/^\/{1,2}im$/i);
  const names = [...images, ...after(/^\/{1,2}fi$/i)];
  if (names.length > 0) return judge.note(images.some(fitsAll), 'process', names.join(', '));
  kill(after(/^\/{1,2}pid$/i), judge);
};

const byName: Program = (call, judge) => {
  const { rest } = optionsOf(call.args, { letters: call.name === 'pkill' ? 'uUgGPst' : 'sut' });
  if (!call.args.some(arg => /^(?:-0|-l|--list)$/.test(arg))) judge.note(false, 'process', rest.join(' ') || null);
};

/** Asks only for an explanation. Behind another option it could be the value of that. */
const isHelp = (args: readonly string[]): boolean => {
  const at = args.findIndex(arg => arg === '--help' || arg === '-h');
  return at !== -1 && !args.slice(0, at).some(arg => arg.startsWith('-'));
};

/** What everybody can get afterwards. The owner asks an agent without a team for it, as with a push. */
const release = (call: Call, judge: Judge): void => judge.note(!judge.isDirect, 'release', call.args.join(' '));

const VALUED = /^(?:-[CFZ]|--(?:filter|dir|prefix|workspace|cwd|registry|tag|access|otp|userconfig|loglevel|cache|config|color|directory|project))$/;

/** Where the next word is that is no option. */
const wordFrom = ({ name, args }: Call, start: number): number => {
  for (let at = start; at < args.length; at += 1) {
    // To pnpm it is the whole workspace, and no name follows.
    if (VALUED.test(args[at]!) || (args[at] === '-w' && name === 'npm')) at += 1;
    else if (!/^[-+]./.test(args[at]!)) return at;
  }
  return args.length;
};

const publish = (call: Call, judge: Judge, words: readonly string[]): void => {
  const at = wordFrom(call, 0);
  if (words.includes(call.args[at] ?? '') && !isDryRun(optionsOf(call.args)) && !isHelp(call.args)) release(call, judge);
};

const packages: Program = (call, judge) => {
  const { args } = call;
  let at = wordFrom(call, 0);
  // `yarn workspace name npm publish`
  while (/^(?:workspace|workspaces|foreach|recursive|npm|exec|dlx|x)$/.test(args[at] ?? '')) at = wordFrom(call, at + (args[at] === 'workspace' ? 2 : 1));
  // `npm run publish` is a script of the project, which does the same as often as not.
  const isScript = /^run(?:-script)?$/.test(args[at] ?? '');
  if (isScript) at = wordFrom(call, at + 1);
  const word = args[at] ?? '';
  const isRelease = ['publish', 'unpublish', 'deprecate'].includes(word) || (word === 'dist-tag' && /^(?:add|rm)$/.test(args[wordFrom(call, at + 1)] ?? ''));
  if (isRelease && !isDryRun(optionsOf(args)) && (isScript || !isHelp(args))) release(call, judge);
  runner('exec', 'dlx', 'x')(call, judge);
};

/** `uv run` and `poetry run` start a program, and `uv publish` is a release. */
const project: Program = (call, judge) => {
  publish(call, judge, ['publish']);
  const at = wordFrom(call, 0);
  if (call.args[at] === 'run') wrapper({ letters: 'pC', names: ['with', 'python', 'extra', 'group', 'directory', 'project', 'package', 'env-file'] })({ ...call, args: call.args.slice(at + 1) }, judge);
};

/** A call of GitHub's interface that changes something. */
const isChange = (args: readonly string[]): boolean => {
  const { has, values, rest } = optionsOf(args, { letters: 'XfFHqtp', names: ['method', 'field', 'raw-field', 'input', 'header', 'jq', 'template', 'preview', 'cache', 'hostname'] });
  const method = (values.get('X') ?? values.get('method'))?.replace(/^=/, '').toUpperCase();
  const hasFields = ['f', 'F', 'field', 'raw-field', 'input'].some(name => has.has(name));
  // There even a question is sent like a change.
  if (rest[1] === 'graphql') return /\bmutation\b/.test(args.join(' '));
  return method === undefined ? hasFields : method !== 'GET' && method !== 'HEAD';
};

const github: Program = (call, judge) => {
  // Which repository it is can stand anywhere, and would hide what is done.
  const args = call.args.filter((arg, at) => !/^(?:-R|--repo$|--repo=)/.test(arg) && !/^(?:-R|--repo)$/.test(call.args[at - 1] ?? ''));
  const text = args.join(' ');
  if (isHelp(args)) return;
  if (/^auth (?:token\b|status\b.*\s(?:-t|--show-token)\b)/.test(text)) judge.note(true, 'system', `gh ${text}`);
  else if (args[0] === 'api' && isChange(args) && !/(?:-X|--method)[ =]*DELETE/i.test(text)) release(call, judge);
  else if (/^(?:repo (?:delete|archive|rename)|release delete|api .*(?:-X|--method)[ =]?DELETE)/i.test(text)) judge.note(true, 'branch', text);
  else if (/^(?:release (?:create|upload|edit)|pr merge|workflow run|secret (?:set|delete)|repo (?:create|edit|sync))\b/i.test(text)) judge.note(!judge.isDirect, 'release', text);
};

const startProcess: Program = (call, judge) => {
  const { named, rest } = parametersOf(call);
  const [name] = named.get('filepath') ?? rest[0] ?? [];
  const args = named.get('argumentlist') ?? rest[1] ?? [];
  if (name !== undefined) judge.call(name, args.length === 1 ? args[0]!.split(/\s+/) : args, call);
};

const inPlace: Program = (call, judge) => {
  const { has, rest } = optionsOf(call.args.filter(arg => arg !== ''), { letters: 'ef', names: ['expression', 'file'] });
  const isInPlace = call.args.some(arg => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith('--in-place'));
  if (isInPlace) for (const file of has.has('e') || has.has('f') || has.has('expression') ? rest : rest.slice(1)) judge.overwrite(file, call);
};

const rsync: Program = (call, judge) => {
  const { has, rest } = optionsOf(call.args, { letters: 'ef', names: ['exclude', 'include', 'rsh', 'filter'] });
  const isRemote = (path: string) => /^[^\\/]{2,}:/.test(path);
  const to = rest.at(-1);
  if (to === undefined || rest.length < 2 || has.has('n') || has.has('dry-run')) return;
  if (has.has('remove-source-files')) removeAll(rest.slice(0, -1).filter(path => !isRemote(path)), call, judge);
  if (isRemote(to)) return;
  if ([...has].some(name => name.startsWith('del'))) judge.remove(to, call);
  else judge.overwrite(to, call);
};

const dd: Program = (call, judge) => {
  for (const arg of call.args) if (arg.startsWith('of=')) judge.overwrite(arg.slice(3), call);
};

const extract: Program = (call, judge) => {
  const { values } = optionsOf(call.args.map((arg, at) => (at === 0 && call.name === 'tar' && /^\w+$/.test(arg) ? `-${arg}` : arg)), { letters: call.name === 'tar' ? 'Cf' : 'd', names: ['directory', 'file'] });
  const to = values.get('C') ?? values.get('d') ?? values.get('directory');
  if (to !== undefined) judge.make(to, call);
};

const forfiles: Program = (call, judge) => {
  const after = (name: RegExp) => call.args.find((_, at) => name.test(call.args[at - 1] ?? ''));
  const folder = after(/^\/{1,2}p$/i) ?? '.';
  const text = after(/^\/{1,2}c$/i);
  const name = after(/^\/{1,2}m$/i);
  const isByDate = after(/^\/{1,2}d$/i) !== undefined;
  if (text !== undefined) judge.script(text.replace(/@(?:path|file|relpath|fname)/gi, `${folder}/${name === undefined && !isByDate ? STAR : foundWith(isByDate || !fitsAll(name))}`), 'cmd', call);
};

const windowsRights: Program = (call, judge) => {
  const isChange = call.name !== 'icacls' || call.args.some(arg => /^\/{1,2}(?:grant|deny|remove|setowner|reset|inheritance|setintegritylevel|restore|substitute)/i.test(arg));
  if (!isChange) return;
  const at = call.args.findIndex(arg => /^\/{1,2}f$/i.test(arg));
  const path = call.name === 'takeown' ? call.args[at + 1] : call.args.find(arg => !/^\/{1,2}[a-z]+/i.test(arg) && !/^[+-][rasho]$/i.test(arg));
  if (path !== undefined) judge.rights(path, call);
};

/** What prints or hands out a password of the owner. */
const security: Program = ({ args }, judge) => {
  if (/^(?:find-(?:generic|internet)-password|dump-keychain|export)$/.test(args.find(arg => !arg.startsWith('-')) ?? '')) judge.note(true, 'system', `security ${args.join(' ')}`);
};

const same = (names: readonly string[], program: Program): [string, Program][] => names.map(name => [name, program]);

/** By name, in every shell. */
const PROGRAMS = new Map<string, Program>([
  ['git', judgeGit],
  ...same(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'trash-put', 'trash-cli', 'rimraf', 'del-cli', 'del', 'rd', 'erase'], removeInUnix),
  ['mv', moveInUnix],
  ['truncate', (call, judge) => removeAll(optionsOf(call.args, { letters: 'sr', names: ['size', 'reference'] }).rest, call, judge)],
  ...same(['cp', 'install'], (call, judge) => {
    const { from, to } = targets(call, call.name === 'cp' ? 'tS' : 'tSmog');
    place(from, to, call, judge);
  }),
  ['ln', link],
  ['tee', (call, judge) => { const { has, rest } = optionsOf(call.args); rest.forEach(path => (has.has('a') || has.has('append') ? judge.append(path, call) : judge.overwrite(path, call))); }],
  ...same(['mkdir', 'touch'], (call, judge) => optionsOf(call.args, { letters: call.name === 'mkdir' ? 'm' : 'drt' }).rest.forEach(path => judge.make(path, call))),
  ['find', find],
  ...same(['fd', 'fdfind'], fd),
  ['xargs', xargs],
  ['sed', inPlace],
  ['rsync', rsync],
  ['dd', dd],
  ...same(['tar', 'unzip'], extract),
  ['chmod', rights(1)],
  ['chown', rights(1)],
  ['chgrp', rights(1)],
  ['chflags', rights(1)],
  ...same(['icacls', 'cacls', 'takeown', 'attrib'], windowsRights),
  ['robocopy', robocopy],
  ['forfiles', forfiles],
  ...same(SHELLS, shell),
  ...same(POWERSHELLS, powershell),
  ['cmd', cmd],
  ...Object.entries(LANGUAGES).map(([name, option]): [string, Program] => [name, language(option)]),
  ['eval', evaluate('bash')],
  ...same(['source', '.'], source),
  ...same(['iex', 'invoke-expression'], evaluate('powershell')),
  ...same([...DOWNLOADERS], download),
  ...same(['certutil', 'bitsadmin'], (call, judge) => { if (call.args.some(arg => /urlcache|transfer/i.test(arg))) { const file = call.args.at(-1)!; judge.overwrite(file, call); const path = judge.absolute(file, call); if (path !== null) call.state.fetched.add(path.toLowerCase()); } }),
  ['kill', stopProcess],
  ...same(['stop-process', 'spps'], stopProcess),
  ['taskkill', taskkill],
  ...same(['pkill', 'killall'], byName),
  ...same(['kill-port', 'fuser'], (call, judge) => { if (call.name === 'kill-port' || call.args.some(arg => /^-\w*k/.test(arg))) judge.note(false, 'unknown_process', call.args.filter(arg => !arg.startsWith('-')).join(' ') || null); }),
  ['sudo', wrapper({ letters: 'ugphCrtRTU', names: ['user', 'group'], folder: 'D' })],
  ['doas', wrapper({ letters: 'uC' })],
  ['env', env],
  ['su', su],
  ['trap', trap],
  ['time', wrapper({ letters: 'fo' })],
  ...same(['command', 'builtin', 'nohup', 'setsid', 'winpty', 'busybox', 'call', 'caffeinate', 'shx', 'cross-env', 'dotenv'], wrapper()),
  ['exec', wrapper({ letters: 'a' })],
  ['nice', wrapper({ letters: 'n' })],
  ['ionice', wrapper({ letters: 'cnp' })],
  ['stdbuf', wrapper({ letters: 'ioe' })],
  ...same(['timeout', 'gtimeout'], wrapper({ letters: 'ks', names: ['signal', 'kill-after'] }, 1)),
  ['watch', wrapper({ letters: 'n' })],
  ['wsl', wrapper({ letters: 'due', names: ['distribution', 'user', 'cd'] })],
  ...same(['npx', 'bunx', 'pnpx'], runner()),
  ...same(['npm', 'pnpm', 'yarn', 'bun'], packages),
  ...same(['cargo', 'twine', 'gem', 'vsce'], (call, judge) => publish(call, judge, ['publish', 'upload', 'push', 'yank', 'unpublish'])),
  ...same(['uv', 'poetry'], project),
  ['changeset', (call, judge) => publish(call, judge, ['publish'])],
  ['semantic-release', (call, judge) => { if (!isDryRun(optionsOf(call.args), 'd') && !isHelp(call.args) && !call.args.includes('--version')) release(call, judge); }],
  ['gh', github],
  ['security', security],
]);

const removeItem: Program = (call, judge) => {
  if (parametersOf(call).has.has('whatif')) return;
  const { named } = parametersOf(call);
  const paths = pathsOf(call, 'path', 'literalpath');
  // Only what fits is deleted.
  const isPicked = named.has('filter') || named.has('include');
  const given = paths.length > 0 ? paths : (call.input ?? []);
  const sign = foundWith([...(named.get('filter') ?? []), ...(named.get('include') ?? [])].some(pattern => !fitsAll(pattern)));
  removeAll(isPicked ? given.map(path => (path.includes(STAR) ? path.replaceAll(STAR, sign) : `${path}/${sign}`)) : given, call, judge);
};

const moveItem: Program = (call, judge) => {
  const { named, rest } = parametersOf(call);
  const from = named.get('path') ?? named.get('literalpath') ?? rest[0] ?? call.input ?? [];
  const to = (named.get('destination') ?? rest[named.has('path') || named.has('literalpath') || rest.length === 1 ? 0 : 1])?.[0] ?? null;
  if (!/^(?:copy-item|cp|copy|cpi)$/.test(call.name)) removeAll(from, call, judge);
  if (to !== null && to !== from[0]) place(from, to, call, judge);
};

const content = (act: 'overwrite' | 'append' | 'remove'): Program => (call, judge) => pathsOf(call, 'path', 'literalpath', 'filepath').forEach(path => judge[act](path, call));

/** Names that mean something else in PowerShell, or only exist there. */
const IN_POWERSHELL = new Map<string, Program>([
  ...same(['remove-item', 'ri', 'rm', 'rmdir', 'del', 'erase', 'rd', 'clear-item', 'cli', 'remove-itemproperty', 'rp', 'clear-itemproperty'], removeItem),
  ...same(['move-item', 'mi', 'mv', 'move', 'copy-item', 'cp', 'copy', 'cpi'], moveItem),
  ...same(['rename-item', 'rni', 'ren'], rename),
  ...same(['clear-content', 'clc'], content('remove')),
  ...same(['set-itemproperty', 'sp', 'new-itemproperty', 'set-content', 'out-file', 'export-csv', 'tee-object', 'tee'], content('overwrite')),
  ...same(['add-content', 'ac'], content('append')),
  ...same(['new-item', 'ni', 'mkdir', 'md'], newItem),
  ...same(['start-process', 'saps', 'start'], startProcess),
  ['set-acl', (call, judge) => pathsOf(call, 'path', 'literalpath').forEach(path => judge.rights(path, call))],
  ['expand-archive', (call, judge) => { const to = (parametersOf(call).named.get('destinationpath') ?? parametersOf(call).rest[1])?.[0]; if (to !== undefined) judge.make(to, call); }],
]);

const IN_CMD = new Map<string, Program>([
  ...same(['del', 'erase', 'rd', 'rmdir'], removeInCmd),
  ['move', copyInCmd(true)],
  ...same(['copy', 'xcopy'], copyInCmd(false)),
  ...same(['ren', 'rename'], rename),
  ['mklink', (call, judge) => { const [to, from] = switchesOf(call.args).rest; addLink(to, from, call, judge); }],
  ...same(['md', 'mkdir'], (call, judge) => call.args.forEach(path => judge.make(path, call))),
  ['start', (call, judge) => { const [name, ...rest] = call.args.filter((arg, at) => !/^\/{1,2}[a-z]+$/i.test(arg) || at > 1); if (name !== undefined) judge.call(name, rest, call); }],
]);

/** `[IO.File]::Delete('x')` and what is like it. */
const ofDotNet = (call: Call, judge: Judge): void => {
  const [first = ''] = call.args;
  if (/::(?:delete|move)$/.test(call.name)) judge.remove(first, call);
  else if (/::(?:write\w*|create|copy)$/.test(call.name) && /\bfile\]/.test(call.name)) judge.overwrite(/copy$/.test(call.name) ? (call.args[1] ?? first) : first, call);
};

/** They only say a text, or the names of files and no word of what is in them. */
const SHOWS_NO_FILE = new Set([
  'echo', 'printf', 'write-output', 'write-host', 'ls', 'dir', 'get-childitem', 'gci', 'stat', 'du', 'test', '[', '[[', 'test-path', 'find', 'fd', 'fdfind', 'realpath', 'readlink', 'cygpath', 'basename', 'dirname',
  'join-path', 'split-path', 'resolve-path', 'rvpa', 'convert-path', 'get-item', 'gi', 'ssh-add',
  // What they write is looked at already, and the rest can be a text.
  'set-content', 'add-content', 'ac', 'out-file',
]);
/** What they start is looked at by itself. */
const STARTS_OTHERS = new Set([...SHELLS, ...POWERSHELLS, 'cmd', 'eval', 'iex', 'invoke-expression', 'sudo', 'doas', 'env', 'su', 'trap', 'command', 'builtin', 'exec', 'nohup', 'time', 'setsid', 'nice', 'ionice', 'stdbuf', 'timeout', 'gtimeout', 'watch', 'caffeinate', 'xargs']);
/** To these also a word without a folder is a file. */
const READS = new Set([
  'cat', 'tac', 'nl', 'head', 'tail', 'less', 'more', 'bat', 'type', 'get-content', 'gc', 'cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'scp', 'rsync', 'tar', 'zip', '7z', 'gzip', 'compress-archive',
  'base64', 'xxd', 'od', 'hexdump', 'strings', 'openssl', 'grep', 'egrep', 'fgrep', 'rg', 'select-string', 'sls', 'sed', 'awk', 'jq', 'diff', 'sort', 'sqlite3', 'curl',
]);
const TAKES_FILES_IN = new Set(['get-content', 'gc', 'cat', 'type', 'select-string', 'sls', 'copy-item', 'cp', 'copy', 'cpi', 'compress-archive']);
/** Only signs in with it, or only a text follows. */
const NO_READING: readonly [RegExp, RegExp][] = [
  [/^(?:ssh|scp|sftp)$/, /^-[iFo]$/],
  [/(?:)/, /^--kubeconfig$/],
  [/^git$/, /^(?:-m|--message|--grep|-S|-G)$/],
  [/^gh$/, /^(?:-t|--title|-b|--body|-n|--notes)$/],
];
const PATTERNS = /^(?:[ef]?grep|rg|select-string|sls|sed|awk)$/;

/** Where a search has what it looks for, which is no file. */
const patternsAt = ({ name, args }: Call): number[] => {
  const isPowerShell = name === 'select-string' || name === 'sls';
  const given = args.flatMap((arg, at) => ((isPowerShell ? /^-patt/i : /^(?:-[^-]*e|--regexp|--expression)$/).test(arg) ? [at + 1] : []));
  if (given.length > 0 || args.some(arg => !isPowerShell && /^-[^-]*[ef]|^--(?:reg|f|e)/.test(arg))) return given;
  return [args.findIndex((arg, at) => !arg.startsWith('-') && !(isPowerShell && /^-(?:path|lit|inc|exc|enc|con)/i.test(args[at - 1] ?? '')))];
};

/** `-v a:b` names two, and the colon of a drive or an address is none of these. */
const COLON = /:(?=[\\/~.](?!\/))(?<!(?:^|[^a-z])[a-z]:)/i;

/** The paths in an argument. `isFile`: it can be nothing else. */
const pathsIn = (arg: string): { path: string; isFile: boolean }[] => {
  const [, sent] = /^(?:-[\w-]*|[\w.-]+=|--[\w-]+=(?:[\w.-]+=)?)?[@<](.+)$/s.exec(arg) ?? [];
  if (sent !== undefined) return [{ path: sent.replace(/;.*$/s, ''), isFile: true }];
  const values = [/^-{0,2}[\w.-]+=(.+)$/s, /^[\w.-]+@(.+)$/s, /^-[a-z]+:(.+)$/is, /^-[a-z]((?:[\\/]|[a-z]:[\\/]).+)$/is].map(pattern => pattern.exec(arg)?.[1]);
  return [arg.startsWith('-') ? undefined : arg, ...values].filter(path => path !== undefined).map(path => ({ path, isFile: false }));
};

/** The files it could show, copy or send away. */
const readBy = (call: Call, judge: Judge): string[] => {
  const { name, args, input, dialect } = call;
  if (SHOWS_NO_FILE.has(name) || STARTS_OTHERS.has(name)) return [];
  const skipped = new Set(PATTERNS.test(name) ? patternsAt(call) : []);
  const signIns = NO_READING.filter(([program]) => program.test(name)).map(([, option]) => option);
  const isReader = READS.has(name);
  const isHome = judge.isOwn('.', call) === 'own';
  // A word can be anything. After `cd ~/.ssh` it must not count as a file in there.
  const isPath = (text: string) => !/^\w{2,}:\/\/(?!\/)/.test(text) && (isReader || /^(?:[\\/.~]|[a-z]:[\\/]|file:)/i.test(text) || (isHome && /[\\/]/.test(text)));
  const paths = args
    .filter((arg, at) => !skipped.has(at) && !/\n/.test(arg) && !signIns.some(option => option.test(args[at - 1] ?? '')))
    .flatMap(pathsIn)
    // Behind the colon is a folder of another computer.
    .flatMap(({ path, isFile }) => (/^(?:scp|sftp|rsync)$/.test(name) ? [path] : path.split(COLON)).filter(each => isFile || isPath(each)));
  // `Get-ChildItem … | Get-Content`
  return dialect === 'powershell' && TAKES_FILES_IN.has(name) ? [...paths, ...(input ?? []).filter(text => !/\n/.test(text))] : paths;
};

/** One that isn't known here is fine: nobody can say what it does. */
const judgeProgram = (call: Call, judge: Judge): void => {
  const { name, file = name, args, dialect } = call;
  if (isUnclear(name)) {
    if (name.includes(FETCHED)) judge.note(true, 'download', null);
    // A name that is put together, with what is usual for deleting.
    else if (args.some(arg => /^-(?:[rf]{1,3}|rec\w*|fo\w*)$|^\/[sq]$/i.test(arg))) judge.note(false, 'unread', args.join(' '));
    return;
  }
  if (name.includes('::')) return ofDotNet(call, judge);
  const text = args.join(' ');
  // With a folder it is that file, whatever it is called.
  if (/[\\/]/.test(file)) runFile(file, call, judge);
  // `sc` is also short for Set-Content.
  const machine = MACHINE.find(([program, rest]) => program.test(name) && rest.test(text));
  if (machine) {
    return judge.note(true, 'machine', `${name} ${text}`.trim());
  }
  const program = (dialect === 'powershell' && (IN_POWERSHELL.get(name) ?? (name === 'sc' ? content('overwrite') : undefined))) || (dialect === 'cmd' && IN_CMD.get(name)) || PROGRAMS.get(name) || PROGRAMS.get(name.replace(/^python[\d.]+$/, 'python3'));
  if (program) return program(call, judge);
  if (!/[\\/]/.test(file)) runFile(file, call, judge);
};

/** Looks at one program and its arguments. */
export const judgeCall = (call: Call, judge: Judge): void => {
  judgeProgram(call, judge);
  for (const path of readBy(call, judge)) judge.read(path, call);
};
