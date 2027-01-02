import { MAX_SHOWN_FILE_CHARS, MAX_SHOWN_PATHS, MAX_SYMBOL_PLACES, OrcError, type FileTree, type Id, type ReadOnlyReason, type Sha, type ShownFile, type TaskState } from '@orc/contracts';
import type { CommittedFiles, Git } from '@orc/git';
import type { Brain } from '../brain/brain.ts';
import { readInside } from '../brain/insideFile.ts';
import { looksSecret } from '../brain/secrets.ts';
import type { Core } from '../core.ts';
import { needMainProject, needProject } from '../emit.ts';
import type { Handlers, Visitor } from '../http/routes.ts';
import { redact } from '../redact.ts';
import { needTask } from '../tasks/steps.ts';
import type { Work } from '../tasks/work.ts';
import { hashOf, replaceInside } from './replaceInside.ts';

/** UTF-8 needs up to three bytes for each. */
const MAX_BYTES = 3 * MAX_SHOWN_FILE_CHARS;
/** Git looks at as many to tell text from other data. */
const BINARY_BYTES = 8_000;
const MARK = '\uFEFF';
/** Its worker goes on in this folder, so a change of the owner comes along with the next commit. */
const GOES_ON: ReadonlySet<TaskState> = new Set<TaskState>(['ready', 'running', 'needs_owner']);

const gone = () => new OrcError('not_found', 'This file does not exist here');

/** At the end of a line, if there is one, and never through a character. */
const cut = (text: string): string => {
  if (text.length <= MAX_SHOWN_FILE_CHARS) return text;
  const kept = text.slice(0, MAX_SHOWN_FILE_CHARS);
  const line = kept.lastIndexOf('\n') + 1;
  return line > 0 ? kept.slice(0, line) : kept.replace(/[\uD800-\uDBFF]$/, '');
};

/** Null when it isn't UTF-8 throughout. The byte order mark stays. */
const decode = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
};

/** With the line breaks that most lines of the file have, and its byte order mark. */
const inShapeOf = (current: Buffer, text: string): Buffer => {
  const before = decode(current) ?? '';
  const all = before.split('\n').length - 1;
  const windows = before.split('\r\n').length - 1;
  const lines = text.replace(MARK, '').replace(/\r\n?/g, '\n');
  return Buffer.from(`${before.startsWith(MARK) ? MARK : ''}${windows * 2 > all ? lines.replaceAll('\n', '\r\n') : lines}`);
};

interface Shown {
  repo: string;
  sha: Sha;
  /** What it is compared with. */
  from: Sha | null;
  source: FileTree['source'];
  /** Where the files lie, or why they can't be changed. */
  folder: string | null;
  readOnly: ReadOnlyReason | null;
}

/**
 * The files of a project, for the owner. What is there is read from what Git has recorded or would record: so no link leads out, and
 * nothing that is ignored can be seen. The PC itself also gets what isn't committed in the project's folder, and may write.
 */
export const createBrowsing = (
  { store: { read } }: Pick<Core, 'store'>,
  git: Pick<Git, 'changedPaths' | 'head' | 'isFolderOf' | 'listFolder' | 'listPaths'>,
  committed: Pick<CommittedFiles, 'open'>,
  work: Pick<Work, 'look' | 'lookAgain'>,
  brain: Pick<Brain, 'entries'>,
): Handlers => {
  const shownOf = async (projectId: Id, taskId: Id | undefined, { arrivedAt }: Pick<Visitor, 'arrivedAt'>, tree?: Sha): Promise<Shown> => {
    const { rootPath: repo, baseBranch, mainState } = needProject(read, projectId);
    const isLocal = arrivedAt === 'local';
    const isHere = mainState === 'here';
    if (taskId === undefined) {
      const look = isLocal ? await work.look(projectId, tree) : null;
      if (look === null) return { repo, sha: await git.head(repo, baseBranch), from: null, source: 'branch', folder: null, readOnly: isLocal ? 'place' : 'device' };
      return { repo, sha: look.tree, from: look.from, source: 'folder', folder: repo, readOnly: isHere ? null : 'place' };
    }
    const task = needTask(read, taskId);
    if (task.projectId !== projectId) throw new OrcError('not_found', 'This task does not exist');
    const look = await work.look(task, tree);
    const sha = look?.tree ?? task.headSha;
    if (sha === null) throw new OrcError('not_found', 'This task has no work on this computer yet');
    const folder = look && isLocal ? task.worktree : null;
    const readOnly = !isLocal ? 'device' : folder === null || !isHere ? 'place' : GOES_ON.has(task.state) ? null : 'review';
    return { repo, sha, from: look?.from ?? task.baseSha, source: 'task', folder, readOnly };
  };

  /** Found by its name in the list, so that the name is never more than a name. */
  const fileIn = async ({ repo, sha }: Shown, path: string) => {
    const end = path.lastIndexOf('/');
    const folder = end < 0 ? '' : path.slice(0, end) || '/';
    const file = (await git.listFolder(repo, sha, folder))?.find(({ name }) => name === path.slice(end + 1));
    if (!file || file.kind === 'folder') throw gone();
    return file;
  };

  const recorded = async (repo: string, id: string): Promise<Uint8Array> => {
    const reader = await committed.open(repo);
    try {
      const bytes = await reader.read(id, MAX_BYTES);
      if (bytes === null) throw gone();
      return bytes;
    } finally {
      await reader.close();
    }
  };

  const textOf = ({ readOnly }: Shown, bytes: Uint8Array): Omit<ShownFile, 'sha'> => {
    if (bytes.subarray(0, BINARY_BYTES).includes(0)) return { text: '', isCut: false, hidden: 'binary', hash: null, readOnly: null };
    const exact = decode(bytes);
    const original = (exact ?? new TextDecoder().decode(bytes)).replace(MARK, '');
    // Before it is cut, or the first half of a secret could be left.
    const whole = redact(original);
    const text = cut(whole);
    const isCut = bytes.length > MAX_BYTES || text.length < whole.length;
    // The first that holds. A character that was cut in half says nothing about the file.
    const problem = readOnly ?? (isCut ? 'cut' : whole !== original ? 'secret' : exact === null || /\r(?!\n)/.test(original) ? 'encoding' : null);
    return { text, isCut, hidden: null, hash: problem === null ? hashOf(bytes) : null, readOnly: problem };
  };

  return {
    projectFiles: async ({ params: { id }, query: { taskId } }, visitor) => {
      const { repo, sha, from, source } = await shownOf(id, taskId, visitor);
      const [paths, different] = await Promise.all([git.listPaths(repo, sha), from === null ? [] : git.changedPaths(repo, from, sha)]);
      const there = new Set(paths);
      return { sha, source, paths: paths.slice(0, MAX_SHOWN_PATHS), changed: different.filter(path => there.has(path)), isCut: paths.length > MAX_SHOWN_PATHS };
    },
    projectFile: async ({ params: { id }, query: { taskId, tree, path } }, visitor) => {
      const shown = await shownOf(id, taskId, visitor, tree);
      const { repo, sha, folder } = shown;
      const file = await fileIn(shown, path);
      const hidden = looksSecret(path) ? 'secret' : file.kind === 'link' ? 'link' : null;
      if (hidden) return { sha, text: '', isCut: false, hidden, hash: null, readOnly: null };
      // As it is in the folder at this moment, because that is what gets written over.
      const now = folder === null ? await recorded(repo, file.id) : await readInside(folder, path, MAX_BYTES);
      if (now === null) throw gone();
      return { sha, ...textOf(shown, now) };
    },
    saveFile: async ({ params: { id }, body: { taskId, path, text, hash } }, visitor) => {
      needMainProject(read, id);
      const shown = await shownOf(id, taskId, visitor);
      const { repo, folder, readOnly } = shown;
      if (folder === null || readOnly !== null) throw new OrcError('rule_broken', 'The files here can only be read now');
      const { kind } = await fileIn(shown, path);
      if (looksSecret(path) || kind !== 'file') throw new OrcError('rule_broken', 'This file can not be changed here');
      // Something else can have taken its place.
      if (!(await git.isFolderOf(repo, taskId === undefined ? undefined : folder))) throw new OrcError('rule_broken', 'This folder is gone, or no longer belongs to the project');
      // All of this took time, in which a check of the task can have begun.
      if (taskId !== undefined && !GOES_ON.has(needTask(read, taskId).state)) throw new OrcError('rule_broken', 'The files here can only be read now');
      const saved = {
        hash: await replaceInside(folder, path, {
          hash,
          maxBytes: MAX_BYTES,
          made: current => {
            // No text is there any more, so a text can't take its place.
            if (decode(current) === null) throw new OrcError('rule_broken', 'This file can not be changed here');
            return inShapeOf(current, text);
          },
        }),
      };
      work.lookAgain(taskId ?? id);
      return saved;
    },
    projectSymbol: ({ params: { id }, query: { name } }) => {
      needProject(read, id);
      let entries: ReturnType<Brain['entries']>['entries'];
      try {
        ({ entries } = brain.entries(id));
      } catch (error) {
        if (error instanceof OrcError && error.code === 'unavailable') return [];
        throw error;
      }
      return entries
        .flatMap(({ path, symbols }) => (looksSecret(path) ? [] : symbols.filter(symbol => symbol.name === name).map(({ line, kind, container }) => ({ path, line, kind, container: container ?? null }))))
        .slice(0, MAX_SYMBOL_PLACES);
    },
  };
};
