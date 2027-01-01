import { optionsOf, type Call, type Judge } from './call.ts';
import { isUnclear } from './script.ts';

const VALUED = ['git-dir', 'work-tree', 'namespace', 'exec-path', 'config-env', 'super-prefix'];

/** `-C`, `--git-dir` and the like, up to the name of what Git should do. */
const start = (args: readonly string[]) => {
  const folders: string[] = [];
  const settings: string[] = [];
  let isElsewhere = false;
  let at = 0;
  for (; at < args.length && args[at]!.startsWith('-'); at += 1) {
    const arg = args[at]!;
    if (arg === '-C') folders.push(args[(at += 1)] ?? '');
    else if (arg === '-c') settings.push(args[(at += 1)] ?? '');
    else if (arg.startsWith('--')) {
      const [name = '', value] = arg.slice(2).split(/=(.*)/s);
      if (name === 'git-dir' || name === 'work-tree') isElsewhere = true;
      if (value === undefined && VALUED.includes(name)) at += 1;
    }
  }
  return { folders, settings, isElsewhere, name: args[at] ?? '', rest: args.slice(at + 1) };
};

/**
 * What Git would do beyond the files of the agent's own copy. A worktree shares branches, tags,
 * stashes and settings with the owner's folder, and nothing brings a deleted one back by itself.
 */
export const judgeGit = (call: Call, judge: Judge): void => {
  const { folders, settings, isElsewhere, name, rest } = start(call.args);
  if (name === '') return;
  let place = call.state.cwd === null ? null : judge.isOwn('.', call);
  let cwd = call.state.cwd;
  for (const folder of folders) {
    place = judge.isOwn(folder, { ...call, state: { ...call.state, cwd } });
    cwd = place === null ? null : judge.absolute(folder, { ...call, state: { ...call.state, cwd } });
  }
  const here: Call = { ...call, state: { ...call.state, cwd } };
  /** A repository in the temporary folder is the agent's own. */
  const isTrial = place === 'temp' && !isElsewhere;
  /** Only files of the agent's copy, which is no loss for anybody else. */
  const isOwnCopy = place === 'own' && !isElsewhere && !judge.isDirect;
  const { has, rest: names } = optionsOf(rest, { letters: name === 'commit' ? 'mFCct' : name === 'tag' ? 'mFu' : name === 'push' ? 'o' : name === 'rebase' ? 'xsX' : '' });
  const target = names.join(' ') || null;
  const isAny = (...options: string[]) => options.some(option => has.has(option));
  /** The owner asks an agent without a team for these, so there it is a question like any other. */
  const branch = (what = target) => !isTrial && judge.note(!judge.isDirect, 'branch', what);
  const history = (what = target) => !isTrial && judge.note(true, 'history', what);

  if (settings.some(setting => /^alias\.[^=]+=\s*!/i.test(setting))) judge.script(settings.find(setting => /^alias\./i.test(setting))!.replace(/^[^!]*!/, ''), 'bash', here);
  if (isUnclear(name)) return judge.note(false, 'unread', null);

  switch (name) {
    case 'push': {
      if (isAny('dry-run', 'n')) return;
      const isForced = isAny('f', 'force', 'force-with-lease', 'force-if-includes', 'd', 'delete', 'mirror', 'prune') || names.slice(1).some(ref => /^[+:]/.test(ref));
      return judge.note(isForced || !judge.isDirect, 'push', target);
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
      if (isAny('B', 'C', 'force-create')) branch();
      // The owner's own changes, not those of a copy.
      else if (judge.isDirect && !isTrial && isAny('f', 'force', 'discard-changes')) history();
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
    case 'config': {
      const isRead = isAny('get', 'get-all', 'get-regexp', 'get-urlmatch', 'list', 'l', 'show-origin') || ['get', 'list'].includes(names[0] ?? '');
      const isChange = isAny('unset', 'unset-all', 'remove-section', 'rename-section', 'replace-all', 'add', 'edit', 'e') || names.length > 1;
      if (isAny('global', 'system') && !isRead && isChange) judge.note(true, 'system', target);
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
