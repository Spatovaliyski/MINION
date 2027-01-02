import { isDryRun, optionsOf, splitWords, type Call, type Judge } from './call.ts';
import { isUnclear, ONE, STAR } from './script.ts';

/** They take the place of `--git-dir` and `--work-tree`. */
const IN_ENVIRONMENT = /^(?:env:)?git_(?:dir|work_tree)$/i;
/** Settings whose value is a program that Git starts. */
const PROGRAM_SETTINGS = /^(?:core\.(?:sshcommand|pager|editor|askpass|fsmonitor|gitproxy)|sequence\.editor|diff\.external|interactive\.difffilter|pager\..+|credential\.(?:.+\.)?helper|gpg\.(?:.+\.)?program|(?:diff|merge|filter|difftool|mergetool)\..+\.(?:command|textconv|driver|clean|smudge|process|cmd))$/i;
/** What takes a value, by the name of what Git should do. */
const WITH_VALUE: Record<string, { letters?: string; names?: readonly string[] }> = {
  commit: { letters: 'mFCct' },
  tag: { letters: 'mFu' },
  rebase: { letters: 'xsX' },
  push: { letters: 'o', names: ['push-option', 'repo', 'receive-pack', 'exec'] },
  'send-pack': { names: ['receive-pack', 'exec', 'push-option', 'remote'] },
  fetch: { letters: 'jo', names: ['depth', 'deepen', 'shallow-since', 'shallow-exclude', 'upload-pack', 'server-option', 'refmap', 'negotiation-tip', 'jobs', 'filter'] },
  pull: { letters: 'jsXo', names: ['depth', 'deepen', 'shallow-since', 'shallow-exclude', 'upload-pack', 'server-option', 'refmap', 'negotiation-tip', 'jobs', 'filter', 'strategy', 'strategy-option'] },
};
/** They change the files or the branch of the folder they are used in. */
const CHANGES_COPY = new Set(['restore', 'reset', 'commit', 'rebase', 'merge', 'pull', 'cherry-pick', 'revert', 'am']);
/** Names of their own, which are no shorter way to write a longer one. */
const WHOLE_NAMES = new Set(['force', 'get', 'unset']);

const quote = (arg: string): string => `'${arg.replaceAll("'", "'\\''")}'`;

/** Whether `git fetch` would move a branch here. `from:refs/remotes/…` is what it does all day. */
const movesBranch = (ref: string): boolean => {
  const [, from = '', to = ''] = /^([^:]*):([^:]+)$/.exec(ref) ?? [];
  // An address, or a folder on a drive.
  if (to === '' || to.startsWith('/')) return false;
  const [, name] = /^(?:refs\/heads\/|heads\/|(?!refs\/|tags\/|remotes\/))(.+)$/.exec(to) ?? [];
  if (name === undefined) return false;
  // `pull/12/head:pr-12` makes a new one, to look at somebody's work.
  const number = /^(?:refs\/)?(?:pull|merge-requests)\/(\d+)\/(?:head|merge)$/.exec(from)?.[1];
  return number === undefined || !new RegExp(`(?:^|\\D)${number}(?:\\D|$)`).test(name);
};

const VALUED = ['git-dir', 'work-tree', 'namespace', 'exec-path', 'config-env', 'super-prefix'];

/** `-C`, `--git-dir` and the like, up to the name of what Git should do. */
const start = (args: readonly string[]) => {
  const folders: string[] = [];
  const settings: string[] = [];
  /** Of `--git-dir` and `--work-tree`. */
  const places: string[] = [];
  let at = 0;
  for (; at < args.length && args[at]!.startsWith('-'); at += 1) {
    const arg = args[at]!;
    if (arg === '-C') folders.push(args[(at += 1)] ?? '');
    else if (arg === '-c') settings.push(args[(at += 1)] ?? '');
    else if (arg.startsWith('--')) {
      const [name = '', value] = arg.slice(2).split(/=(.*)/s);
      if (name === 'git-dir' || name === 'work-tree') places.push(value ?? args[at + 1] ?? '');
      if (value === undefined && VALUED.includes(name)) at += 1;
    }
  }
  return { folders, settings, places, before: args.slice(0, at), name: args[at] ?? '', rest: args.slice(at + 1) };
};

/** `git checkout` with files puts back what they were, and with a branch it only changes to that. */
const namesFiles = (rest: readonly string[], names: readonly string[], isNew: boolean): boolean => {
  const at = rest.indexOf('--');
  return (at !== -1 && at < rest.length - 1) || (names.length > 1 && !isNew) || names.some(name => /^(?:\.{1,2}(?:[\\/]|$)|:)/.test(name) || name.includes(STAR) || name.includes(ONE)) || rest.some(arg => arg.startsWith('--pathspec-f'));
};

/**
 * What Git would do beyond the files of the agent's own copy. A worktree shares branches, tags,
 * stashes and settings with the owner's folder, and nothing brings a deleted one back by itself.
 */
export const judgeGit = (call: Call, judge: Judge): void => {
  const { folders, settings, places, before, name, rest } = start(call.args);
  if (name === '') return;
  let place = call.state.cwd === null ? null : judge.isOwn('.', call);
  let cwd = call.state.cwd;
  for (const folder of folders) {
    place = judge.isOwn(folder, { ...call, state: { ...call.state, cwd } });
    cwd = place === null ? null : judge.absolute(folder, { ...call, state: { ...call.state, cwd } });
  }
  const here: Call = { ...call, state: { ...call.state, cwd } };
  const inEnvironment = [...call.state.variables].flatMap(([variable, values]) => (IN_ENVIRONMENT.test(variable) ? values : [])).filter(Boolean).map(path => judge.isOwn(path, here));
  const isElsewhere = places.length > 0 || inEnvironment.some(each => each === null || each === 'other');
  /** Somebody else's copy, such as the owner's, with work in it that may be nowhere else. */
  const isForeign = place === 'other' || inEnvironment.includes('other') || places.some(path => judge.isOwn(path, here) === 'other');
  /** A repository in the temporary folder is the agent's own. */
  const isTrial = place === 'temp' && !isElsewhere;
  /** Only files of the agent's copy, which is no loss for anybody else. */
  const isOwnCopy = place === 'own' && !isElsewhere && !judge.isDirect;
  const options = optionsOf(rest, Object.hasOwn(WITH_VALUE, name) ? WITH_VALUE[name] : {});
  const { has, rest: names } = options;
  const target = names.join(' ') || null;
  /** Git takes the start of a long name for the whole. */
  const isAny = (...wanted: string[]) => wanted.some(option => has.has(option) || (option.length > 1 && [...has].some(given => given.length > 1 && option.startsWith(given) && !WHOLE_NAMES.has(given))));
  /** The owner asks an agent without a team for these, so there it is a question like any other. */
  const branch = (what = target) => !isTrial && judge.note(!judge.isDirect, 'branch', what);
  const history = (what = target) => !isTrial && judge.note(true, 'history', what);

  /** What Git would start because of a setting. `more`: what follows the other name that it gives a command, or null when that isn't used. */
  const readSetting = (key: string, value: string, before: readonly string[], more: readonly string[] | null) => {
    if (/^\s*!/.test(value)) judge.script([value.replace(/^\s*!/, ''), ...(more ?? []).map(quote)].join(' '), 'bash', here);
    else if (/^alias\./i.test(key)) {
      if (more) judge.call('git', [...before, ...splitWords(value), ...more], call);
    } else if (PROGRAM_SETTINGS.test(key)) judge.script(value, 'bash', here);
  };
  for (const setting of settings) {
    const [key = '', value] = setting.split(/=(.*)/s);
    if (value === undefined) continue;
    const at = before.indexOf(setting);
    const isUsed = key.toLowerCase() === `alias.${name.toLowerCase()}`;
    // Without itself, or one that names itself would never end.
    readSetting(key, value, [...before.slice(0, at - 1), ...before.slice(at + 1)], isUsed ? rest : null);
  }
  if (isUnclear(name)) return judge.note(false, 'unread', null);
  if (rest[0] === '--help' || (rest.length === 1 && rest[0] === '-h')) return;
  if (isForeign && CHANGES_COPY.has(name) && !(name === 'commit' && isDryRun(options))) history(target ?? name);

  switch (name) {
    case 'push':
    case 'send-pack': {
      if (isDryRun(options, 'n')) return;
      const isForced = isAny('f', 'force', 'force-with-lease', 'force-if-includes', 'd', 'delete', 'mirror', 'prune') || names.some(ref => /^[+:]/.test(ref));
      return isForced ? judge.note(true, 'force_push', target) : judge.note(!judge.isDirect, 'push', target);
    }
    case 'branch':
      if (isAny('d', 'D', 'delete', 'm', 'M', 'move', 'C', 'f', 'force')) branch();
      return;
    case 'tag':
      if (isAny('d', 'delete', 'f', 'force')) branch();
      return;
    case 'checkout':
    case 'switch':
      // Moves a branch that is there already.
      if (isAny('B', 'C', 'force-create', 'ignore-other-worktrees')) branch();
      // The owner's own changes, not those of a copy.
      else if ((judge.isDirect || isForeign) && isAny('f', 'force', 'discard-changes')) history(target ?? name);
      else if (isForeign && name === 'checkout' && namesFiles(rest, names, isAny('b', 'orphan', 't', 'track'))) history(target ?? name);
      return;
    case 'fetch':
    case 'pull':
      if (names.slice(1).some(movesBranch)) branch();
      return;
    case 'read-tree':
      if (isForeign && isAny('u', 'reset')) history(target ?? name);
      return;
    case 'worktree':
      if (['remove', 'prune', 'move'].includes(names[0] ?? '')) branch(names[1] ?? null);
      return;
    case 'update-ref':
    case 'filter-branch':
    case 'filter-repo':
      return void history();
    case 'symbolic-ref':
      if (isAny('d', 'delete') || names.length > 1) history();
      return;
    case 'reflog':
      if (['expire', 'delete', 'drop'].includes(names[0] ?? '')) history();
      return;
    case 'stash':
      // All worktrees share one list.
      if (['clear', 'drop'].includes(names[0] ?? '')) history();
      return;
    case 'gc':
      if (rest.some(arg => /^--prune(?:=(?:now|all))?$/.test(arg)) || rest.join(' ').includes('--prune now')) history();
      return;
    case 'prune':
      if (!isAny('n', 'dry-run')) history();
      return;
    case 'remote':
      if (['remove', 'rm', 'rename', 'set-url', 'prune'].includes(names[0] ?? '')) branch(names[1] ?? null);
      return;
    case 'reset':
      if (isAny('hard', 'merge', 'keep') && !isOwnCopy) history(target ?? 'HEAD');
      return;
    case 'clean':
      if (!isAny('f', 'force') || isAny('n', 'dry-run')) return;
      if (isTrial || isOwnCopy) return;
      // With a path only that part goes, as with any other command that deletes.
      if (names.length > 0) return names.forEach(path => judge.remove(path, here));
      return judge.note(true, place === 'own' ? 'history' : 'outside', cwd);
    case 'rm':
      if (!isAny('cached', 'n', 'dry-run')) for (const path of names) judge.remove(path, here);
      return;
    case 'mv':
      for (const path of names.slice(0, -1)) judge.remove(path, here);
      return;
    case 'bisect': {
      const [program, ...args] = names[0] === 'run' ? rest.slice(rest.indexOf('run') + 1) : [];
      if (program !== undefined) judge.call(program, args, here);
      return;
    }
    case 'config': {
      const isRead = isAny('get', 'get-all', 'get-regexp', 'get-urlmatch', 'list', 'l', 'show-origin') || ['get', 'list'].includes(names[0] ?? '');
      const isChange = isAny('unset', 'unset-all', 'remove-section', 'rename-section', 'replace-all', 'add', 'edit', 'e') || names.length > 1;
      if (isAny('global', 'system') && !isRead && isChange) judge.note(true, 'system', target);
      const [key = '', value] = names[0] === 'set' ? names.slice(1) : names;
      if (!isRead && value !== undefined) readSetting(key, value, before, []);
      return;
    }
    case 'submodule':
      if (names[0] === 'foreach') judge.script(rest.slice(rest.indexOf('foreach') + 1).filter(arg => arg !== '--recursive').join(' '), 'bash', here);
      return;
    case 'rebase': {
      const at = rest.findIndex(arg => arg === '-x' || arg === '--exec');
      if (at !== -1) judge.script(rest[at + 1] ?? '', 'bash', here);
      return;
    }
    default:
  }
};
