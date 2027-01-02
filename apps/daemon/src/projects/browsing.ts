import { MAX_SHOWN_FILE_CHARS, MAX_SHOWN_PATHS, MAX_SYMBOL_PLACES, OrcError, type ChangedTree, type FileTree, type Id, type ReadOnlyReason, type Sha, type ShownFile, type TaskState } from '@orc/contracts';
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
import { hasRepository, makeInside, renameInside } from './placeInside.ts';
import { hashOf, replaceInside } from './replaceInside.ts';
import { BINARY_BYTES, createFileSearch } from './searching.ts';

/** UTF-8 needs up to three bytes for each. */
const MAX_BYTES = 3 * MAX_SHOWN_FILE_CHARS;
const MARK = '\uFEFF';
/** Its worker goes on in this folder, so a change of the owner comes along with the next commit. */
const GOES_ON: ReadonlySet<TaskState> = new Set<TaskState>(['ready', 'running', 'needs_owner']);

/** A file, or something in a folder of this name. */
const isAt = (path: string) => (file: string): boolean => file === path || file.startsWith(`${path}/`);
/** Of a file, and of a folder whose name says it of all that is inside. */
const hidesSecret = (path: string): boolean => looksSecret(path) || looksSecret(`${path}/x`);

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
  committed: Pick<CommittedFiles, 'list' | 'open'>,
  work: Pick<Work, 'look' | 'lookAgain'>,
  brain: Pick<Brain, 'entries'>,
): Handlers => {
  const search = createFileSearch(committed);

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
  const entryIn = async ({ repo, sha }: Shown, path: string) => {
    const end = path.lastIndexOf('/');
    const folder = end < 0 ? '' : path.slice(0, end) || '/';
    const entry = (await git.listFolder(repo, sha, folder))?.find(({ name }) => name === path.slice(end + 1));
    if (!entry) throw gone();
    return entry;
  };

  const fileIn = async (shown: Shown, path: string) => {
    const file = await entryIn(shown, path);
    if (file.kind === 'folder') throw gone();
    return file;
  };

  const treeOf = async ({ repo, sha, from, source, readOnly }: Shown): Promise<FileTree> => {
    const [paths, different] = await Promise.all([git.listPaths(repo, sha), from === null ? [] : git.changedPaths(repo, from, sha)]);
    const there = new Set(paths);
    return { sha, source, paths: paths.slice(0, MAX_SHOWN_PATHS), changed: different.filter(path => there.has(path)), isCut: paths.length > MAX_SHOWN_PATHS, canChange: readOnly === null };
  };

  /** What is there, for the PC itself and only while the files there can be changed. */
  const needFolder = async (id: Id, taskId: Id | undefined, visitor: Visitor): Promise<Shown & { folder: string }> => {
    needMainProject(read, id);
    const shown = await shownOf(id, taskId, visitor);
    const { folder, readOnly } = shown;
    if (folder === null || readOnly !== null) throw new OrcError('rule_broken', 'The files here can only be read now');
    return { ...shown, folder };
  };

  /** Right before something is written: looking took time, in which the folder or its task can have changed. */
  const needSameFolder = async ({ repo, folder }: Shown & { folder: string }, taskId: Id | undefined): Promise<void> => {
    // Something else can have taken its place.
    if (!(await git.isFolderOf(repo, taskId === undefined ? undefined : folder))) throw new OrcError('rule_broken', 'This folder is gone, or no longer belongs to the project');
    // A check of the task can have begun.
    if (taskId !== undefined && !GOES_ON.has(needTask(read, taskId).state)) throw new OrcError('rule_broken', 'The files here can only be read now');
  };

  /** All files after one was made or renamed. Undoes that when Git leaves it out: here it could never be seen again. */
  const treeWith = async (id: Id, taskId: Id | undefined, visitor: Visitor, path: string, undo: () => Promise<void>): Promise<ChangedTree> => {
    work.lookAgain(taskId ?? id);
    const shown = await shownOf(id, taskId, visitor);
    if (!(await git.listPaths(shown.repo, shown.sha)).some(isAt(path))) {
      await undo();
      work.lookAgain(taskId ?? id);
      throw new OrcError('rule_broken', 'Git leaves out files of this name');
    }
    return { path, tree: await treeOf(shown) };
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
      return treeOf(await shownOf(id, taskId, visitor));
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
      const shown = await needFolder(id, taskId, visitor);
      const { kind } = await fileIn(shown, path);
      if (looksSecret(path) || kind !== 'file') throw new OrcError('rule_broken', 'This file can not be changed here');
      await needSameFolder(shown, taskId);
      const saved = {
        hash: await replaceInside(shown.folder, path, {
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
    makeFile: async ({ params: { id }, body: { taskId, path } }, visitor) => {
      const shown = await needFolder(id, taskId, visitor);
      if (path.split('/').some((_, index, parts) => hidesSecret(parts.slice(0, index + 1).join('/')))) throw new OrcError('rule_broken', 'A file of this name usually holds secrets');
      await needSameFolder(shown, taskId);
      const made = await makeInside(shown.folder, path);
      return treeWith(id, taskId, visitor, made.path, made.undo);
    },
    renameFile: async ({ params: { id }, body: { taskId, path, name } }, visitor) => {
      const shown = await needFolder(id, taskId, visitor);
      const { repo, sha, folder } = shown;
      const { kind } = await entryIn(shown, path);
      const next = `${path.slice(0, path.lastIndexOf('/') + 1)}${name}`;
      if (kind === 'link') throw new OrcError('rule_broken', 'This can not be renamed here');
      // With another name, what it holds could be shown.
      if (hidesSecret(path) || hidesSecret(next)) throw new OrcError('rule_broken', 'A file of this name usually holds secrets');
      if (kind === 'folder') {
        // A repository inside knows where it lies, and would be broken.
        const inside = new Set((await git.listPaths(repo, sha)).filter(isAt(path)));
        for (const file of await committed.list(repo, sha)) inside.delete(file.path);
        for (const link of inside) if (await hasRepository(folder, link)) throw new OrcError('rule_broken', 'There is another repository in this folder');
      }
      await needSameFolder(shown, taskId);
      await renameInside(folder, path, name);
      return treeWith(id, taskId, visitor, next, () => renameInside(folder, next, path.slice(path.lastIndexOf('/') + 1)));
    },
    searchFiles: ({ params: { id }, query: { taskId, text, matchCase, reader } }, visitor) =>
      search(`${visitor.device?.id ?? ''} ${reader}`, { text, matchCase }, () => shownOf(id, taskId, visitor)),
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
