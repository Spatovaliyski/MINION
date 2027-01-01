import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { APP_SLUG, type CommandResult, type InstallableName, type ProgramInfo, type ProgramName } from '@orc/contracts';
import { envValue, type Os } from './environment.ts';

/** The first run of a freshly installed program took 17.5 s here, probably because of the virus scanner. */
const VERSION_TIMEOUT_MS = 30_000;

const VERSION: Record<ProgramName, RegExp> = {
  git: /^git version (\d+\.\d+(?:\.\d+)?)/m,
  claude: /^(\d+\.\d+\.\d+\S*) \(Claude Code\)/m,
  codex: /^codex\S* (\d+\.\d+\.\d+\S*)/m,
  tailscale: /^(\d+\.\d+\.\d+\S*)\s*$/m,
};

const CODEX_TARGETS: Record<string, { pkg: string; triple: string }> = {
  'windows-x64': { pkg: '@openai/codex-win32-x64', triple: 'x86_64-pc-windows-msvc' },
  'windows-arm64': { pkg: '@openai/codex-win32-arm64', triple: 'aarch64-pc-windows-msvc' },
  'macos-x64': { pkg: '@openai/codex-darwin-x64', triple: 'x86_64-apple-darwin' },
  'macos-arm64': { pkg: '@openai/codex-darwin-arm64', triple: 'aarch64-apple-darwin' },
};

const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

const foldersIn = (folder: string): string[] => {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(folder, entry.name));
  } catch {
    return [];
  }
};

/** Relative entries are skipped: they would run whatever lies in the current folder. */
export const pathFolders = (env: NodeJS.ProcessEnv, system: Os): string[] =>
  (envValue(system, env, 'PATH') ?? '')
    .split(system === 'windows' ? ';' : ':')
    .map(folder => folder.replace(/^"|"$/g, ''))
    .filter(folder => (system === 'windows' ? path.win32 : path.posix).isAbsolute(folder));

/** The native program behind the `codex` command that npm installs, which is only a Node script. */
const nativeCodex = (packageRoot: string, system: Os): string | null => {
  const target = CODEX_TARGETS[`${system}-${process.arch}`];
  if (!target || !existsSync(packageRoot)) return null;
  const root = realpathSync(packageRoot);
  let vendor = path.join(root, 'vendor');
  try {
    vendor = path.join(path.dirname(createRequire(path.join(root, 'package.json')).resolve(`${target.pkg}/package.json`)), 'vendor');
  } catch {
    // Older packages carry the program themselves.
  }
  const exe = path.join(vendor, target.triple, 'bin', system === 'windows' ? 'codex.exe' : 'codex');
  return isFile(exe) ? exe : null;
};

/** npm and pnpm write `.cmd` files that name the script to run, relative to their own folder. */
const scriptInShim = (shim: string): string | null => {
  const [, script] = /"([^"\r\n]*[\\/]node_modules[\\/][^"\r\n]+)"\s+%\*/.exec(readFileSync(shim, 'utf8')) ?? [];
  if (!script) return null;
  return path.resolve(path.dirname(shim), script.replace(/^%~?dp0%?[\\/]?/i, ''));
};

/** The real Git inside an unpacked Git for Windows. Its makers moved it from `mingw64` to `ucrt64`. */
const gitIn = (root: string): string | null => ['ucrt64', 'mingw64', 'clangarm64', 'mingw32'].map(kind => path.join(root, kind, 'bin', 'git.exe')).find(isFile) ?? null;

/**
 * What Git for Windows puts into PATH only starts the real Git, which makes every command take
 * about half as long again. Git finds its own helpers without it.
 */
const nativeGit = (launcher: string): string | null => {
  const [folder, root] = [path.dirname(launcher), path.dirname(path.dirname(launcher))];
  if (!/^(cmd|bin)$/i.test(path.basename(folder))) return null;
  return gitIn(root);
};

/** The real program behind a file the owner chose or PATH led to, or null if it can't be started directly. */
const realProgram = (name: ProgramName, file: string, system: Os): string | null => {
  if (!isFile(file)) return null;
  const isShim = system === 'windows' && /\.(cmd|bat)$/i.test(file);
  const target = isShim ? scriptInShim(file) : realpathSync(file);
  if (name === 'codex' && target && /[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/.test(target)) {
    return nativeCodex(path.resolve(target, '../..'), system);
  }
  if (isShim) return target && /\.exe$/i.test(target) && isFile(target) ? target : null;
  if (system === 'windows' && !/\.exe$/i.test(file)) return null;
  return name === 'git' && system === 'windows' ? (nativeGit(target ?? file) ?? file) : file;
};

const numbers = (version: string) => version.split('.').map(part => Number.parseInt(part, 10) || 0);
const newestFirst = (a: string, b: string): number => {
  const [left, right] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (right[i] ?? 0) - (left[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

/** Claude-Data/<package>/claude-code/<version>/<hash>/claude.exe. Only names are read there. */
const appCopies = (localAppData: string): string[] =>
  foldersIn(path.join(localAppData, 'Claude-Data'))
    .flatMap(app => foldersIn(path.join(app, 'claude-code')))
    .filter(folder => /^\d+\.\d+\.\d+/.test(path.basename(folder)))
    .sort((a, b) => newestFirst(path.basename(a), path.basename(b)))
    .flatMap(foldersIn)
    .map(folder => path.join(folder, 'claude.exe'))
    .filter(isFile);

/** The program inside an unpacked package of its maker. */
export const ownExe = (folder: string, name: InstallableName, system: Os): string => {
  if (name === 'git') return gitIn(folder) ?? path.join(ownGitFolder(folder), 'git.exe');
  const file = system === 'windows' ? `${name}.exe` : name;
  return name === 'claude' ? path.join(folder, file) : path.join(folder, 'vendor', CODEX_TARGETS[`${system}-${process.arch}`]?.triple ?? '', 'bin', file);
};

/** What Git's own package has for PATH: the `git` command and nothing that hides a program of the system. */
export const ownGitFolder = (folder: string): string => path.join(folder, 'cmd');

/** The versions of a program that this app installed, newest first. */
export const ownVersions = (programsDir: string, name: InstallableName): { folder: string; version: string }[] =>
  foldersIn(path.join(programsDir, name))
    .map(folder => ({ folder, version: path.basename(folder) }))
    .filter(({ version }) => /^\d+\.\d+\.\d+$/.test(version))
    .sort((a, b) => newestFirst(a.version, b.version));

type Candidate = Pick<ProgramInfo, 'path' | 'source'>;

/** Every place worth trying, best first, whether or not something is there. */
export const listPlaces = (name: ProgramName, env: NodeJS.ProcessEnv, system: Os, home: string): string[] => {
  const windows = system === 'windows';
  const under = (variable: string, ...parts: string[]) => {
    const folder = envValue(system, env, variable);
    return folder ? [path.join(folder, ...parts)] : [];
  };
  const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name];
  const onPath = pathFolders(env, system).flatMap(folder => names.map(file => path.join(folder, file)));
  const localBin = path.join(home, '.local', 'bin', names[0]!);
  const homebrew = ['/opt/homebrew/bin', '/usr/local/bin'].map(folder => path.posix.join(folder, name));
  const npm = under('APPDATA', 'npm', `${name}.cmd`);

  const places: Record<ProgramName, string[]> = {
    git: windows
      ? [
          ...onPath,
          ...under('ProgramFiles', 'Git', 'cmd', 'git.exe'),
          ...under('ProgramW6432', 'Git', 'cmd', 'git.exe'),
          ...under('LOCALAPPDATA', 'Programs', 'Git', 'cmd', 'git.exe'),
        ]
      : [...onPath, ...homebrew, '/usr/bin/git'],
    // The official installer comes first: its launcher path stays the same when it updates itself.
    claude: windows ? [localBin, ...onPath, ...under('LOCALAPPDATA', 'Microsoft', 'WinGet', 'Links', 'claude.exe'), ...npm] : [localBin, ...homebrew, ...onPath],
    codex: windows ? [...onPath, ...npm] : [...onPath, ...homebrew, localBin],
    tailscale: windows
      ? [...onPath, ...under('ProgramFiles', 'Tailscale', 'tailscale.exe'), ...under('ProgramW6432', 'Tailscale', 'tailscale.exe')]
      : // The app is also the command. It puts one into /usr/local/bin only when asked to.
        [...onPath, ...homebrew, '/Applications/Tailscale.app/Contents/MacOS/Tailscale'],
  };
  return places[name];
};

const listCandidates = (name: ProgramName, { env, system, home, programsDir }: FinderDeps): Candidate[] => {
  const windows = system === 'windows';
  const localAppData = envValue(system, env, 'LOCALAPPDATA');
  const installed = listPlaces(name, env, system, home)
    .map(file => realProgram(name, file, system))
    .filter(file => file !== null)
    .map((file): Candidate => ({ path: file, source: 'system' }));
  const own =
    programsDir === undefined || name === 'tailscale'
      ? []
      : ownVersions(programsDir, name)
          .map(({ folder }) => ownExe(folder, name, system))
          .filter(isFile)
          .map((file): Candidate => ({ path: file, source: 'own' }));
  // An agent's own copy comes first: the owner asked for it, perhaps because the one on the computer
  // is too old. Git's is there because there was none, and one installed later knows the owner's logins.
  const found = name === 'git' ? [...installed, ...own] : [...own, ...installed];
  if (name === 'claude' && windows && localAppData) {
    found.push(...appCopies(localAppData).map((file): Candidate => ({ path: file, source: 'app' })));
  }
  const seen = new Set<string>();
  return found.filter(candidate => {
    const key = windows ? candidate.path.toLowerCase() : candidate.path;
    return seen.has(key) ? false : seen.add(key);
  });
};

/** On a Mac without the developer tools, /usr/bin/git only opens an installation dialog. */
const isMacPlaceholder = (file: string) =>
  file === '/usr/bin/git' && !['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app'].some(place => existsSync(place));

export interface FinderDeps {
  system: Os;
  env: NodeJS.ProcessEnv;
  home: string;
  /** Where this app puts the programs it installs. */
  programsDir?: string;
  run(exe: string, args: string[], options: { cwd: string; extraEnv: Record<string, string>; timeoutMs: number }): Promise<CommandResult>;
}

export const createProgramFinder = (deps: FinderDeps) => {
  const { system, run } = deps;
  /** Asking for the version starts the program, so ask again only when the file has changed. */
  const versions = new Map<string, Promise<string | null>>();

  const askVersion = async (name: ProgramName, exe: string): Promise<string | null> => {
    // An empty folder instead of the owner's own ~/.claude and ~/.codex, which are none of our business.
    // The last variable keeps the Mac app from opening its window.
    const scratch = mkdtempSync(path.join(os.tmpdir(), `${APP_SLUG}-version-`));
    try {
      const { stdout, code } = await run(exe, ['--version'], {
        cwd: scratch,
        extraEnv: { CLAUDE_CONFIG_DIR: scratch, CODEX_HOME: scratch, DISABLE_AUTOUPDATER: '1', TAILSCALE_BE_CLI: '1' },
        timeoutMs: VERSION_TIMEOUT_MS,
      });
      return code === 0 ? (VERSION[name].exec(stdout)?.[1] ?? null) : null;
    } finally {
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Something still uses it. An empty folder left in temp is no reason to lose the answer.
      }
    }
  };

  const versionOf = async (name: ProgramName, exe: string): Promise<string | null> => {
    const { size, mtimeMs } = statSync(exe);
    const key = [name, exe, size, mtimeMs].join('|');
    const version = versions.get(key) ?? askVersion(name, exe);
    versions.set(key, version);
    // A failure may be passing, such as a file that is still being written.
    if ((await version.catch(() => null)) === null) versions.delete(key);
    return version;
  };

  return async (name: ProgramName, override?: string | null): Promise<ProgramInfo | null> => {
    const chosen = override ? (path.isAbsolute(override) ? realProgram(name, override, system) : null) : null;
    const candidates: Candidate[] = override ? (chosen ? [{ path: chosen, source: 'setting' }] : []) : listCandidates(name, deps);
    for (const candidate of candidates) {
      if (system === 'macos' && isMacPlaceholder(candidate.path)) continue;
      const version = await versionOf(name, candidate.path);
      if (version) return { ...candidate, version };
    }
    return null;
  };
};
