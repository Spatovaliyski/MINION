import path from 'node:path';

export type Os = 'windows' | 'macos';

/** Without PSModulePath on purpose: each PowerShell sets its own, and inheriting that of another version breaks it. */
const WINDOWS = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'OS', 'TEMP', 'TMP',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PUBLIC',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ALLUSERSPROFILE',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER',
];

const MACOS = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', '__CF_USER_TEXT_ENCODING'];

const NETWORK = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

/** Folders of developer tools. Without them a gate can fail here although it works in the owner's terminal. */
const TOOLCHAINS = [
  'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'DOTNET_ROOT', 'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME',
  'PNPM_HOME', 'NVM_HOME', 'NVM_SYMLINK', 'NVM_DIR', 'VOLTA_HOME', 'TZ',
];

/** Programs opened from the Finder get a PATH without these. */
const macosFolders = (home: string) => ['/opt/homebrew/bin', '/usr/local/bin', path.posix.join(home, '.local/bin')];

/** What lets Git sign in as the owner does in a terminal. Agents never get these: they could push with them. */
const SIGN_IN = ['SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT'];

/**
 * What the owner's shell is asked for: all that is passed on below, except for what every program on a Mac has from the system.
 * Nothing else of the shell is read.
 */
export const SHELL_NAMES: readonly string[] = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', ...NETWORK, ...NETWORK.map(name => name.toLowerCase()), ...TOOLCHAINS];

/** `base` is only ever filtered by name, so a new secret in it can't slip through. `folders` go to the end of PATH. */
export const buildEnv = (os: Os, base: NodeJS.ProcessEnv, extra: Record<string, string> = {}, { signIn = false, folders: more = [] }: { signIn?: boolean; folders?: readonly string[] } = {}): Record<string, string> => {
  // Windows ignores the case of names, and two spellings of one name would make the result unpredictable.
  const key = (name: string) => (os === 'windows' ? name.toUpperCase() : name);
  const allowed = new Set([
    ...(os === 'windows' ? WINDOWS : MACOS),
    ...NETWORK,
    ...NETWORK.map(name => name.toLowerCase()),
    ...TOOLCHAINS,
    ...(signIn ? SIGN_IN : []),
  ].map(key));

  const result = new Map<string, [name: string, value: string]>();
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && allowed.has(key(name))) result.set(key(name), [name, value]);
  }
  if (os === 'macos') {
    const folders = [...(base.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':'), ...macosFolders(base.HOME ?? '/')];
    result.set('PATH', ['PATH', [...new Set(folders)].filter(folder => folder !== '').join(':')]);
  }
  if (more.length > 0) {
    const [name, value] = result.get('PATH') ?? ['PATH', ''];
    result.set('PATH', [name, [value, ...more].filter(part => part !== '').join(os === 'windows' ? ';' : ':')]);
  }
  for (const [name, value] of Object.entries(extra)) result.set(key(name), [name, value]);
  return Object.fromEntries(result.values());
};

/** Reads a variable the way the system does. */
export const envValue = (os: Os, env: NodeJS.ProcessEnv, name: string): string | undefined =>
  os === 'windows' ? Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1] : env[name];
