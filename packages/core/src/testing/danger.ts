import type { CommandShell, Danger } from '@orc/contracts';
import { createCommandCheck, createHarmlessCheck, type Surroundings } from '../index.ts';

/* The check gets texts. Nothing here runs a command, and nothing may be added that does. */

const WINDOWS: Surroundings = {
  isWindows: true,
  home: 'C:\\Users\\Ann',
  privateDirs: ['C:\\Users\\Ann\\.minion', 'C:\\Users\\Ann\\.claude', 'C:\\Users\\Ann\\.codex'],
  env: {
    SYSTEMROOT: 'C:\\Windows',
    SYSTEMDRIVE: 'C:',
    PROGRAMFILES: 'C:\\Program Files',
    APPDATA: 'C:\\Users\\Ann\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\Ann\\AppData\\Local',
    COMPUTERNAME: 'DESK',
  },
};
const MAC: Surroundings = { isWindows: false, home: '/Users/ann', privateDirs: ['/Users/ann/.minion', '/Users/ann/.claude', '/Users/ann/.codex'], env: {} };

const onWindows = { root: 'C:\\Users\\Ann\\.minion\\worktrees\\w1', tempDir: 'C:\\Users\\Ann\\.minion\\scratch\\t-acc', accountDir: 'C:\\Users\\Ann\\.minion\\accounts\\acc' };
const onMac = { root: '/Users/ann/.minion/worktrees/w1', tempDir: '/Users/ann/.minion/scratch/t-acc', accountDir: '/Users/ann/.minion/accounts/acc' };

type More = Partial<{ cwd: string | null; isDirect: boolean; root: string; world: Partial<Surroundings> }>;

const checkOn =
  (world: Surroundings, place: typeof onMac) =>
  (shell: CommandShell, command: string, { world: more, ...rest }: More = {}): Danger | null =>
    createCommandCheck({ ...world, ...more })({ isDirect: false, ...place, cwd: rest.root ?? place.root, ...rest, shell, command });

/** For an agent in a worktree of MINION, on the computer of somebody called Ann. */
export const windows = checkOn(WINDOWS, onWindows);
export const mac = checkOn(MAC, onMac);
/** In Bash, as Git Bash would pass it on. */
export const cmd = (line: string): string => `cmd /c '${line}'`;

const readsOn =
  (world: Surroundings, place: typeof onMac) =>
  (shell: CommandShell, command: string, { world: more, ...rest }: More = {}): boolean =>
    createHarmlessCheck({ ...world, ...more })({ isDirect: false, ...place, cwd: rest.root ?? place.root, ...rest, shell, command });

/** Whether nobody has to be asked. */
export const windowsReads = readsOn(WINDOWS, onWindows);
export const macReads = readsOn(MAC, onMac);
