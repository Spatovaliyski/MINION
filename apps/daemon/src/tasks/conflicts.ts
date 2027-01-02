import { mergeConflictMessage } from '@orc/core';
import { OrcError, taskAddress, type Id, type Ms, type ProjectRecord, type Reader, type Sha, type TaskConflict, type TaskRecord, type Writer } from '@orc/contracts';
import type { Git } from '@orc/git';
import { need } from '../emit.ts';
import { named } from '../merging/texts.ts';
import { post } from './post.ts';
import { cut, firstSentence } from './text.ts';

/** Conflicts that are named one by one. */
const MAX_FILES = 200;
/** Merged tasks that are asked about, the newest first. */
const MAX_ASKED = 30;
const MAX_NAMED = 3;
const MAX_TITLE = 120;

export type FoundConflict = Omit<TaskConflict, 'at'>;

/** What a merged task did, in one line, for somebody whose files it changed too. All of it was written by agents. */
export const landedLine = ({ id, title, submission }: TaskRecord): string => {
  const said = submission === null ? '' : firstSentence(submission.summary);
  return `Task ${id}: ${cut(title, MAX_TITLE)}${said === '' ? '' : ` - ${said}`}`;
};

export const filesOf = ({ facts }: Pick<TaskRecord, 'facts'>): string[] => facts?.files.map(({ path }) => path) ?? [];

/** The merged tasks that changed these files since the branch last had the base branch. Only a hint for the worker, so a commit that Git no longer has keeps nothing. */
export const findAuthors = async (read: Reader, git: Pick<Git, 'isAncestor'>, { id: projectId, rootPath }: ProjectRecord, range: { had: Sha | null; latest: Sha }, files: readonly string[]): Promise<Id[]> => {
  const changed = new Set(files);
  const candidates = read
    .tasks({ projectId, states: ['merged'] })
    .filter(task => task.mergeSha !== null && filesOf(task).some(file => changed.has(file)))
    .toSorted((a, b) => b.stateSince - a.stateSince)
    .slice(0, MAX_ASKED);
  const found: Id[] = [];
  try {
    for (const { id, mergeSha } of candidates) {
      if (range.had !== null && (await git.isAncestor(rootPath, mergeSha as Sha, range.had))) break;
      if (await git.isAncestor(rootPath, mergeSha as Sha, range.latest)) found.push(id);
      if (found.length === MAX_NAMED) break;
    }
  } catch (error) {
    if (!(error instanceof OrcError)) throw error;
  }
  return found;
};

export const conflictReason = (baseBranch: string, files: readonly string[]): string => `The work conflicts with the latest ${baseBranch} in ${named(files)}`;

/** Tells the worker, whose folder holds the open merge. Belongs into one transaction with what stores the conflict. */
export const tellConflict = (w: Writer, newId: () => Id, { id: taskId, projectId }: Pick<TaskRecord, 'id' | 'projectId'>, baseBranch: string, { files, with: authors }: FoundConflict, at: Ms): void => {
  const more = files.length <= MAX_FILES ? '' : `\n\nAnd ${files.length - MAX_FILES} more. "git diff --name-only --diff-filter=U" lists all of them.`;
  const landed = authors.map(id => landedLine(need(w.task(id), 'task')));
  const body = `${mergeConflictMessage({ baseBranch, files: files.slice(0, MAX_FILES), landed })}${more}`;
  post(w, newId, { key: `merge_conflict:${newId()}`, projectId, taskId, sender: 'system', recipient: taskAddress(taskId), body, badge: 'failed', wakes: true }, at);
};

const FILE_NAME = /[\w@.~-]+(?:[\\/][\w@.~[\]()-]+)*\.[a-z]\w{0,7}\b/gi;
const textOf = ({ title, brief, acceptance }: Pick<TaskRecord, 'title' | 'brief' | 'acceptance'>): string => `${title}\n${brief}\n${acceptance}`;
export const namesIn = (text: string): string[] => [...new Set([...text.matchAll(FILE_NAME)].map(([name]) => name.replaceAll('\\', '/').replace(/^\.\//, '')))];
const isSameFile = (a: string, b: string): boolean => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/**
 * Open tasks that change files which this one names, or name them as well. A guess from its text, so it is advice and nothing more.
 * Those that it waits for anyway are no news.
 */
export const findOverlaps = (read: Reader, { id, projectId, dependsOn, ...task }: TaskRecord): { id: Id; files: string[] }[] => {
  const names = namesIn(textOf(task));
  if (task.kind === 'report' || names.length === 0) return [];
  return read
    .tasks({ projectId, states: ['ready', 'running', 'verifying', 'review', 'merging', 'needs_owner'] })
    .filter(other => other.id !== id && !other.backlog && other.kind !== 'report' && !dependsOn.includes(other.id) && !other.dependsOn.includes(id))
    .map(other => {
      const theirs = [...filesOf(other), ...namesIn(textOf(other))];
      return { id: other.id, files: names.filter(name => theirs.some(file => isSameFile(file, name))) };
    })
    .filter(({ files }) => files.length > 0)
    .slice(0, MAX_NAMED);
};
