import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { editorSchema, OrcError, type Editor, type FolderEntry, type Platform } from '@orc/contracts';
import { envValue, type Os } from './environment.ts';
import { pathFolders } from './programs.ts';

/** What of this app, and of the tools that start it, the owner's programs must not get. */
const NOT_THE_OWNERS = [
  /^(ORC|MINION)_/i,
  // VS Code and others that are built on Electron would start as a plain Node with it.
  /^ELECTRON_/i,
  /^NODE_CHANNEL_/i,
  /^npm_/i,
  /^INIT_CWD$/i,
];

/** The owner's environment as it is, unlike `buildEnv`: a terminal without the owner's own variables would be a strange one. */
export const ownerEnv = (base: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(Object.entries(base).flatMap(([name, value]) => (value === undefined || NOT_THE_OWNERS.some(pattern => pattern.test(name)) ? [] : [[name, value]])));

/**
 * One program with its arguments. No command is ever put together: a folder's name is one whole argument, or only the
 * folder that the program starts in.
 */
export interface Start {
  exe: string;
  args: string[];
  cwd: string;
  /** It hands over to another program and ends, so its exit code says whether that worked. */
  isLauncher: boolean;
}

/** Starts it apart from this process, so that it goes on when this one ends. Resolves when it runs. */
export const startForOwner = ({ exe, args, cwd, isLauncher }: Start, env: Record<string, string>): Promise<void> =>
  new Promise((resolve, reject) => {
    const failed = (reason: string) => reject(new OrcError('unavailable', `Could not run ${path.basename(exe)}: ${reason}`));
    // Windows ends every child of Node together with it unless it is detached.
    const child = spawn(exe, args, { cwd, env, detached: true, stdio: 'ignore' });
    child.once('error', error => failed(error.message));
    if (isLauncher) child.once('exit', code => (code === 0 ? resolve() : failed(`it ended with code ${code}`)));
    else child.once('spawn', resolve);
    child.unref();
  });

/** Where each editor is. `command` is what its installer adds to PATH on Windows, from which another place is found. */
const EDITORS: Record<Editor, { app: string; windows: { exe: string; folder: string; command: string } }> = {
  vscode: { app: 'Visual Studio Code.app', windows: { exe: 'Code.exe', folder: 'Microsoft VS Code', command: 'code.cmd' } },
  cursor: { app: 'Cursor.app', windows: { exe: 'Cursor.exe', folder: 'cursor', command: 'cursor.cmd' } },
  windsurf: { app: 'Windsurf.app', windows: { exe: 'Windsurf.exe', folder: 'Windsurf', command: 'windsurf.cmd' } },
  zed: { app: 'Zed.app', windows: { exe: 'Zed.exe', folder: 'Zed', command: 'zed.exe' } },
};

export interface OpenerDeps {
  system: Os;
  env: NodeJS.ProcessEnv;
  systemRoot: string;
  home: string;
  /** Tests look at what would be started, and start nothing. */
  exists?(file: string): boolean;
  start?(start: Start, env: Record<string, string>): Promise<void>;
}

/** Not `stat`: the Windows Terminal is an alias of the system, which can be started but not followed. */
const isThere = (file: string): boolean => {
  try {
    return lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
};

export const createOpener = ({ system, env, systemRoot, home, exists = isThere, start = startForOwner }: OpenerDeps): Pick<Platform, 'findEditors' | 'openFolder'> => {
  const { join, dirname, extname, isAbsolute } = system === 'windows' ? path.win32 : path.posix;
  const under = (variable: string, ...parts: string[]): string[] => {
    const folder = envValue(system, env, variable);
    return folder ? [join(folder, ...parts)] : [];
  };
  const onPath = (): string[] => (system === 'windows' ? pathFolders(env, system) : []);

  const editorPlaces = (editor: Editor): string[] => {
    const { app, windows } = EDITORS[editor];
    if (system === 'macos') return [join('/Applications', app), join(home, 'Applications', app)];
    const { exe, folder, command } = windows;
    // Its command lies in "bin", either right beside the program or in "resources/app" below it.
    const besideCommand = onPath()
      .filter(place => exists(join(place, command)))
      .flatMap(place => [join(place, '..', exe), join(place, '..', '..', '..', exe)]);
    return [...under('LOCALAPPDATA', 'Programs', folder, exe), ...under('ProgramFiles', folder, exe), ...under('ProgramW6432', folder, exe), ...besideCommand];
  };
  const findEditor = (editor: Editor): string | undefined => editorPlaces(editor).find(exists);

  /** A fixed command that starts in the folder. The Windows Terminal would read a ";" in a name as the start of another command. */
  const windowsTerminal = (folder: string): Start => {
    const terminal = [...under('LOCALAPPDATA', 'Microsoft', 'WindowsApps', 'wt.exe'), ...onPath().map(place => join(place, 'wt.exe'))].find(exists);
    if (terminal) return { exe: terminal, args: ['-d', '.'], cwd: folder, isLauncher: false };
    // Apart from this process PowerShell would have no window, and only `start` gives it one. These words never change:
    // the folder is only where they run.
    const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { exe: join(systemRoot, 'System32', 'cmd.exe'), args: ['/d', '/c', 'start', powershell], cwd: folder, isLauncher: true };
  };

  const macOpen = (...args: string[]): Start => ({ exe: '/usr/bin/open', args, cwd: '/', isLauncher: true });

  const startOf = (folder: string, entry: FolderEntry): Start => {
    if (entry === 'files') {
      // Explorer splits its arguments at commas, so it gets no name either.
      if (system === 'windows') return { exe: join(systemRoot, 'explorer.exe'), args: ['.'], cwd: folder, isLauncher: false };
      // A folder named like an app would be started. With an ending, it is only shown in the folder around it.
      return extname(folder) === '' ? macOpen('-a', 'Finder', folder) : macOpen('-R', folder);
    }
    if (entry === 'terminal') return system === 'windows' ? windowsTerminal(folder) : macOpen('-a', 'Terminal', folder);
    const editor = findEditor(entry);
    if (editor === undefined) throw new OrcError('unavailable', 'This editor is not on this computer');
    return system === 'windows' ? { exe: editor, args: [folder], cwd: dirname(editor), isLauncher: false } : macOpen('-a', editor, folder);
  };

  return {
    findEditors: () => editorSchema.options.filter(editor => findEditor(editor) !== undefined),
    openFolder: async (folder, entry) => {
      if (!isAbsolute(folder)) throw new OrcError('invalid', 'Only a full path can be opened');
      await start(startOf(folder, entry), ownerEnv(env));
    },
  };
};
