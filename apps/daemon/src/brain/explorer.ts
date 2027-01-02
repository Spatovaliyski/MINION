import { lstat } from 'node:fs/promises';
import { explore, indexFiles, type Explored, type FileEntry } from '@orc/brain';
import type { Caller, Id, Sha } from '@orc/contracts';
import type { CommittedFiles, Git } from '@orc/git';
import type { Core } from '../core.ts';
import { needProject } from '../emit.ts';
import { describeError } from '../log.ts';
import { redact } from '../redact.ts';
import { needTask } from '../tasks/steps.ts';
import type { Brain } from './brain.ts';
import { isInside, readInside } from './insideFile.ts';
import { looksSecret } from './secrets.ts';

/** Larger files are data. */
const MAX_BYTES = 1024 * 1024;
/** Files that differ from the index. More than an agent changes, and every question reads them. */
const MAX_CHANGED = 300;
/** Folders that are remembered. More agents than usually work at once. */
const MAX_FOLDERS = 8;

export interface Explorer {
  /**
   * Answers with code from the folder the caller works in, as it is now and without secrets. Null when that folder is not on this
   * computer. Throws `unavailable` before the first index.
   */
  explore(caller: Pick<Caller, 'projectId' | 'taskId'>, query: string): Promise<Explored | null>;
}

/** What a folder has that the index lacks. */
interface Changes {
  base: readonly FileEntry[];
  gone: string;
  mine: FileEntry[];
  /** Both together. */
  entries: readonly FileEntry[];
}

/** What the agents ask about the code. The index knows the base branch, and each agent has changed something of it in a folder of its own. */
export const createExplorer = ({ store: { read }, log }: Pick<Core, 'store' | 'log'>, git: Pick<Git, 'head' | 'status'>, committed: Pick<CommittedFiles, 'changed'>, brain: Pick<Brain, 'entries'>): Explorer => {
  /** The last used one is last. */
  const folders = new Map<string, Changes>();

  /** The folder of its session. Null when another computer has it. */
  const folderOf = async (projectId: Id, taskId: Id | null): Promise<string | null> => {
    const { rootPath } = needProject(read, projectId);
    if (taskId === null) return rootPath;
    const { kind, machineId, worktree } = needTask(read, taskId);
    if (machineId !== null) return null;
    const folder = kind === 'report' ? rootPath : worktree;
    return folder !== null && (await lstat(folder).catch(() => null))?.isDirectory() ? folder : null;
  };

  /** Paths whose content may be another one than in the index, what isn't committed first. */
  const changedIn = async (rootPath: string, folder: string, sha: Sha): Promise<string[]> => {
    const [{ dirty }, head] = await Promise.all([git.status(folder), git.head(folder)]);
    const done = head === sha ? [] : ((await committed.changed(rootPath, sha, head)) ?? []);
    // Of a secret one the index has the path, and more is never shown.
    return [...new Set([...dirty, ...done])].filter(file => !looksSecret(file)).slice(0, MAX_CHANGED);
  };

  const entriesIn = async (projectId: Id, folder: string): Promise<readonly FileEntry[]> => {
    const { sha, entries: base } = brain.entries(projectId);
    const { rootPath } = needProject(read, projectId);
    const before = folders.get(folder);
    try {
      const changed = await changedIn(rootPath, folder, sha);
      const isThere = await Promise.all(changed.map(file => isInside(folder, file)));
      const there = changed.filter((_, i) => isThere[i]);
      const gone = changed.filter((_, i) => !isThere[i]).sort().join('\0');
      const mine = await indexFiles({ files: there.map(file => ({ path: file })), previous: before?.mine ?? [], read: (file, maxBytes) => readInside(folder, file, maxBytes) });
      const isSame = before?.base === base && before.gone === gone && mine.changed.length + mine.removed.length === 0;
      const replaced = new Set(changed);
      const entries = isSame ? before.entries : changed.length === 0 ? base : [...base.filter(entry => !replaced.has(entry.path)), ...mine.entries].sort((a, b) => (a.path < b.path ? -1 : 1));
      folders.delete(folder);
      folders.set(folder, { base, gone, mine: mine.entries, entries });
      const [oldest] = folders.keys();
      if (folders.size > MAX_FOLDERS) folders.delete(oldest!);
      return entries;
    } catch (error) {
      // What it has changed is still read from its folder. Only new files are missing.
      log('warn', 'The index could not be compared with the folder of an agent', { projectId, ...describeError(error) });
      return base;
    }
  };

  return {
    explore: async ({ projectId, taskId }, query) => {
      const folder = await folderOf(projectId, taskId);
      if (folder === null) return null;
      const entries = await entriesIn(projectId, folder);
      const readText = async (file: string): Promise<string | null> => {
        const bytes = await readInside(folder, file, MAX_BYTES);
        // With its byte order mark, if it has one: the index knows the file by all of its bytes.
        return bytes === null || bytes.length > MAX_BYTES ? null : bytes.toString('utf8');
      };
      const found = await explore({ query, entries, read: readText });
      return { ...found, text: redact(found.text) };
    },
  };
};
