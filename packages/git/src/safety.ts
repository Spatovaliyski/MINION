/** One setting for a Git command. It outranks every configuration file. */
export type ConfigEntry = readonly [key: string, value: string];

export interface ScopedEntry {
  scope: string;
  key: string;
  value: string;
}

/** Applies to every command. */
export const FIXED_CONFIG: readonly ConfigEntry[] = [
  // Nothing in a repository may start a program or ask a question.
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['commit.gpgSign', 'false'],
  ['protocol.allow', 'never'],
  // A repository hidden in a subfolder of a project must not be mistaken for the project.
  ['safe.bareRepository', 'explicit'],
  // Git would look for changes inside submodules by running `git status` with their configuration.
  ['submodule.recurse', 'false'],
  ['diff.ignoreSubmodules', 'dirty'],
  // Maintenance runs in the background after our command has ended, and holds locks.
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
  // An old recorded resolution would hide a conflict.
  ['rerere.enabled', 'false'],
  ['merge.autoStash', 'false'],
  // Other spellings of .git that Windows or a Mac would take for it. A commit can come from either.
  ['core.protectNTFS', 'true'],
  ['core.protectHFS', 'true'],
  ['core.longpaths', 'true'],
  ['core.quotePath', 'false'],
  // `true` makes a file with mixed line endings impossible to commit.
  ['core.safecrlf', 'false'],
  // The owner's own Git may be updating a branch at this moment.
  ['core.filesRefLockTimeout', '5000'],
  ['core.packedRefsTimeout', '5000'],
  ['i18n.commitEncoding', 'utf-8'],
  ['i18n.logOutputEncoding', 'utf-8'],
];

export const FIXED_ENV: Readonly<Record<string, string>> = {
  // Some decisions read Git's messages.
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_EDITOR: ':',
  // Reading must not get in the way of the owner's own Git.
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: 'none',
  // A replacement would show another commit than the one that was approved.
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_LITERAL_PATHSPECS: '1',
};

export const configEnv = (entries: readonly ConfigEntry[]): Record<string, string> => {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
};

/**
 * For everything that runs in a worktree without our own overrides: agents, setup and gates. Pass
 * it to `Platform.minimalEnv`. Deep folders such as node_modules pass the classic Windows limit,
 * and writing the setting into the repository would change the owner's configuration.
 *
 * HUSKY=0: installing the packages of many projects also runs `husky`, which sets core.hooksPath.
 * All worktrees share one .git/config, so that would be the owner's.
 */
export const worktreeEnv: Readonly<Record<string, string>> = { ...configEnv([['core.longpaths', 'true']]), HUSKY: '0' };

/** Reads `git config --list --show-scope --null`. */
export const parseConfig = (output: string): ScopedEntry[] => {
  const fields = output.split('\0');
  const entries: ScopedEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const text = fields[i + 1]!;
    const end = text.indexOf('\n');
    // A key without a value means true.
    entries.push({ scope: fields[i]!, key: end < 0 ? text : text.slice(0, end), value: end < 0 ? 'true' : text.slice(end + 1) });
  }
  return entries;
};

const FILTER = /^filter\.(.+)\.(?:clean|smudge|process)$/s;
const HOOK = /^hook\.(.+)\.(?:command|event)$/s;
const MERGE_DRIVER = /^merge\..+\.driver$/s;
const MERGE_OPTIONS = /^branch\..+\.mergeoptions$/s;
const CREDENTIAL_HELPER = /^credential\.(?:.+\.)?helper$/s;
/** Used by git-lfs, which the owner's own configuration may start. */
const OTHER_PROGRAM = /^(?:core\.(?:sshcommand|askpass|gitproxy)|lfs\.(?:.+\.)?(?:clean|smudge|path|standalonetransferagent))$/s;

/** Git's normal merge of text. An empty command would silently keep our side. */
const PLAIN_MERGE = 'git merge-file --marker-size=%L -L ours -L base -L theirs %A %O %B';

/**
 * Overrides programs that the repository itself configures, by what the owner configured for the
 * whole computer (git-lfs, usually) or by nothing. Hooks are off wherever they come from.
 */
export const neutralize = (entries: readonly ScopedEntry[]): ConfigEntry[] => {
  const fromRepo = entries.filter(({ scope }) => scope === 'local' || scope === 'worktree');
  const fromOwner = entries.filter(({ scope }) => scope === 'system' || scope === 'global');
  const ownerValue = (key: string) => fromOwner.findLast(entry => entry.key === key)?.value;
  const names = (list: readonly ScopedEntry[], pattern: RegExp) =>
    new Set(list.map(({ key }) => pattern.exec(key)?.[1]).filter(name => name !== undefined));

  const result: ConfigEntry[] = [];
  for (const name of names(entries, HOOK)) result.push([`hook.${name}.enabled`, 'false']);

  for (const name of names(fromRepo, FILTER)) {
    const programs = ['clean', 'smudge', 'process'].map(part => [`filter.${name}.${part}`, ownerValue(`filter.${name}.${part}`)] as const);
    for (const [key, value] of programs) result.push([key, value ?? '']);
    // Without the owner's program Git now fails, but only if a file needs it. Going on instead
    // would commit the plain text of files that the repository means to encrypt.
    const known = programs.some(([, value]) => value);
    result.push([`filter.${name}.required`, known ? (ownerValue(`filter.${name}.required`) ?? 'false') : 'true']);
  }

  if (fromRepo.some(({ key }) => CREDENTIAL_HELPER.test(key))) {
    // The empty value clears the list.
    result.push(['credential.helper', '']);
    for (const { key, value } of fromOwner) if (CREDENTIAL_HELPER.test(key)) result.push([key, value]);
  }

  for (const key of new Set(fromRepo.map(entry => entry.key))) {
    if (MERGE_DRIVER.test(key)) result.push([key, ownerValue(key) ?? PLAIN_MERGE]);
    else if (MERGE_OPTIONS.test(key)) result.push([key, '']);
    else if (OTHER_PROGRAM.test(key)) result.push([key, ownerValue(key) ?? '']);
  }
  return result;
};

/** Settings that depend on the folder can't be checked before the folder exists. */
export const hasConditionalInclude = (entries: readonly ScopedEntry[]): boolean =>
  entries.some(({ scope, key }) => (scope === 'local' || scope === 'worktree') && key.startsWith('includeif.'));
