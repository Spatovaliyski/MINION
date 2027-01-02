import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { DANGER_REASONS, MCP_SERVER_NAME, namesGitFolder, type CheckCommand, type CommandShell, type Danger, type TurnAccess } from '@orc/contracts';
import { TODO_TOOL } from './todo.ts';

const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const FILE_WRITERS = ['Edit', 'Write', 'NotebookEdit'];
const SEARCHES = ['Glob', 'Grep'];
const SHELLS = new Map<string, CommandShell>([['Bash', 'bash'], ['PowerShell', 'powershell']]);
const COMMANDS = [...SHELLS.keys()];
/** For the agent the owner works with directly. A worker has no use for them, and its brief says what it needs. */
const WEB_TOOLS = ['WebSearch', 'WebFetch'];
/**
 * Everything an agent may use. Left out on purpose: subagents, workflows, schedules, monitors
 * and worktrees, which would bypass the board, the slots and the quota rules. The to-do list is a note to itself
 * and to the owner, so a turn that may only read can have it too.
 */
export const toolsFor = (access: TurnAccess, isDirect = false, hasTodo = false): string[] => [
  ...READ_TOOLS,
  ...(access === 'read' ? [] : [...FILE_WRITERS, ...COMMANDS, 'TaskStop', ...(isDirect ? WEB_TOOLS : [])]),
  ...(hasTodo ? [TODO_TOOL] : []),
];

export const TEAM_TOOLS = `mcp__${MCP_SERVER_NAME}__`;

export type Verdict = { decision: 'deny' | 'ask'; reason: string; danger?: Danger } | null;

export interface GuardedTurn {
  access: TurnAccess;
  /** As in `TurnRequest`. */
  isDirect?: boolean;
  /** As in `TurnRequest`. */
  hasTodo?: boolean;
  /** As in `TurnRequest`. */
  isLent?: boolean;
  /** The worktree, or the project's own folder. */
  root: string;
  /** The account's folder, which holds the login. */
  accountDir: string;
  /** The app's folder, with the logins of the other accounts, the database and the logs. */
  dataDir: string;
  /** Inside the app's folder. Claude Code puts long output there and tells the agent to read it. */
  tempDir: string;
  checkCommand: CheckCommand;
}

const deny = (reason: string): Verdict => ({ decision: 'deny', reason });

/** What is wrong with a command, in any mode. Throws when it can't be checked, and then it must not run. */
export const dangerOf = (turn: GuardedTurn, tool: string, input: unknown, cwd: string | null): Danger | null => {
  const shell = SHELLS.get(tool);
  if (!shell) return null;
  const command = typeof input === 'object' && input !== null && 'command' in input ? input.command : undefined;
  if (typeof command !== 'string') throw new Error('The command is not a text');
  const { root, tempDir, accountDir, isDirect = false } = turn;
  return turn.checkCommand({ shell, command, cwd, root, tempDir, accountDir, isDirect });
};

/**
 * Sees every tool call, also those the permission mode allows by itself. Null means no objection.
 * It limits the file tools exactly. Of a shell command it knows only the text. So what looks destructive
 * waits for the owner, and what a program does stays for the approval prompts and, on macOS, for the sandbox.
 */
export const checkToolCall = async (turn: GuardedTurn, tool: string, input: unknown, shellCwd: string | null): Promise<Verdict> => {
  const cwd = shellCwd ?? turn.root;
  if (tool.startsWith(TEAM_TOOLS)) return null;
  if (!toolsFor(turn.access, turn.isDirect, turn.hasTodo).includes(tool)) return deny(`${tool} is not available here.`);
  const args = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;

  if (COMMANDS.includes(tool)) {
    const danger = dangerOf(turn, tool, input, shellCwd);
    if (danger) return { decision: 'ask', reason: `MINION stopped this command: ${DANGER_REASONS[danger.why]}.`, danger };
    const mentionsGitData = typeof args.command === 'string' && namesGitFolder(args.command);
    return turn.access === 'write' && mentionsGitData ? { decision: 'ask', reason: 'The command names the .git folder.', danger: { isCertain: false, why: 'git_folder', target: null } } : null;
  }

  const writes = FILE_WRITERS.includes(tool);
  const given = [args.file_path, args.notebook_path, args.path].filter(path => path !== undefined);
  // A search without a path looks through the current folder.
  if (given.length === 0 && SEARCHES.includes(tool)) given.push(cwd);
  if (given.length === 0) return writes ? deny('The file path is missing.') : null;
  // Each tool reads only one of these names, but which one it is must not be a guess.
  for (const path of given) {
    const verdict = typeof path === 'string' ? await checkPath(turn, { tool, writes, path, cwd }) : deny('The file path is not a text.');
    if (verdict) return verdict;
  }
  return null;
};

const checkPath = async (turn: GuardedTurn, call: { tool: string; writes: boolean; path: string; cwd: string }): Promise<Verdict> => {
  const { tool, writes, cwd } = call;
  const target = await locate(call.path, cwd);
  if (target === null) return deny(writes ? 'Use a plain path inside your working folder.' : 'Use a full path without shortcuts such as ~.');

  // This computer's own disks are also shares, such as \\localhost\C$, and there no path looks private.
  const isShare = (path: string) => path.startsWith('\\\\');
  if (isShare(target) && parse(target).root.toLowerCase() !== parse(await realpath(turn.root)).root.toLowerCase()) return deny('Network paths are not available here.');

  if (writes) {
    const root = await realpath(turn.root);
    if (hasGitSegment(relative(root, target))) return deny('The .git folder is managed by MINION. Do not change it.');
    if (turn.access === 'write' && !isInside(target, root)) return deny(`You can only change files inside ${turn.root}.`);
  }

  const real = async (path: string) => (await locate(path, cwd)) ?? path;
  const [root, accountDir, dataDir] = await Promise.all([real(turn.root), real(turn.accountDir), real(turn.dataDir)]);
  // By its place and not by where it leads: an agent could put a link there.
  const tempDir = join(dataDir, relative(turn.dataDir, turn.tempDir));
  if (turn.isLent) {
    const isOwn = isInside(target, root) || (!writes && [join(accountDir, 'projects'), tempDir].some(folder => isOwnOutput(target, folder, [turn.root, root])));
    return isOwn ? null : deny(`For this work you can only ${writes ? 'change' : 'read'} files inside ${turn.root}.`);
  }
  const holds = (folder: string) => isInside(target, folder) || (tool !== 'Read' && isInside(folder, target));
  // Long tool output is stored under `projects`, and the agent is told to read it from there.
  if (holds(accountDir)) return isInside(target, join(accountDir, 'projects')) ? null : deny('The folder with the account login is private.');
  if (holds(dataDir) && ![root, join(dataDir, 'worktrees'), tempDir].some(folder => isInside(target, folder))) {
    return deny('The folder of MINION is private.');
  }
  return null;
};

/** Claude Code names a folder after the working folder, and cuts off what is too long for a name. */
const MAX_FOLDER_NAME = 200;
/**
 * Whether a file lies in what Claude Code keeps for one of these working folders. An account has the conversations of all its work
 * side by side, also of work for somebody else.
 */
const isOwnOutput = (target: string, folder: string, roots: readonly string[]): boolean => {
  if (!isInside(target, folder)) return false;
  const parts = relative(folder, target).split(sep);
  return roots.some(root => {
    const name = root.replace(/[^a-zA-Z0-9]/g, '-');
    return parts.some(part => part === name || (name.length > MAX_FOLDER_NAME && part.startsWith(name.slice(0, MAX_FOLDER_NAME))));
  });
};

export const isInside = (path: string, parent: string): boolean => {
  const way = relative(parent, path);
  return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way));
};

/** Windows ignores dots and spaces at the end of a name, and `name:stream` belongs to `name`. */
const hasGitSegment = (path: string): boolean =>
  path.split(/[\\/]/).some(part => part.replace(/:.*$/, '').replace(/[. ]+$/, '').toLowerCase() === '.git');

/**
 * Where a write would really end up, with links followed and Windows short names expanded.
 * The file itself may not exist yet. Null when that can't be said for certain.
 */
const locate = async (given: string, cwd: string): Promise<string | null> => {
  let path = given;
  // Claude Code expands `~` and trims by itself, so these could mean another file there than here.
  if (path !== path.trim() || path === '' || path.includes('\0') || path.startsWith('~')) return null;
  // Git Bash spellings of a drive, which only mean a drive where paths have them.
  if (/^[a-z]:/i.test(cwd)) path = path.replace(/^(?:\/cygdrive)?\/([a-z])(?=\/|$)/i, '$1:/');

  const full = resolve(cwd, path);
  // Windows can drop dots and spaces at the end of a name, and then `link.` is `link`. Node does not.
  if (sep === '\\' && /[. ](\\|$)/.test(full)) return null;
  let existing = full;
  while (true) {
    try {
      return resolve(await realpath(existing), relative(existing, full));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
      // A link to something that doesn't exist: writing to it would create the target.
      if (await lstat(existing).then(found => found.isSymbolicLink(), () => false)) return null;
      if (existing === parse(existing).root) return null;
      existing = dirname(existing);
    }
  }
};
