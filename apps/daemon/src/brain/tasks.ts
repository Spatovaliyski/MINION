import type { Id, Reader, Sha, TaskRecord } from '@orc/contracts';
import type { CommittedFiles } from '@orc/git';

const MAX_SHOWN = 20;
/** Each one not seen before takes a Git command. */
const MAX_LOOKED_AT = 100;
const AT_ONCE = 4;
const MAX_REMEMBERED = 1000;

/** What a merged task brought in, or what a task's branch has now. */
const rangeOf = ({ mergeBaseSha, mergeSha, headSha, state }: TaskRecord, base: Sha): [Sha, Sha] | null => {
  if (state === 'merged' && mergeBaseSha && mergeSha) return [mergeBaseSha, mergeSha];
  return headSha ? [base, headSha] : null;
};

/** Finds the tasks that worked on some files. Two commits always have the same difference, so it is remembered. */
export const createTaskFinder = (read: Reader, committed: CommittedFiles) => {
  const known = new Map<string, Promise<ReadonlySet<string>>>();

  const changedIn = (root: string, base: Sha, head: Sha): Promise<ReadonlySet<string>> => {
    const key = `${base}..${head}`;
    let found = known.get(key);
    if (!found) {
      if (known.size >= MAX_REMEMBERED) known.clear();
      found = committed.changed(root, base, head).then(paths => new Set(paths));
      known.set(key, found);
      found.catch(() => known.delete(key));
    }
    return found;
  };

  /** Newest first, at most 20. */
  return async (project: { id: Id; rootPath: string }, base: Sha, files: readonly string[]): Promise<Id[]> => {
    const tasks = read
      .tasks({ projectId: project.id })
      .sort((a, b) => b.createdAt - a.createdAt)
      .flatMap(task => {
        const range = rangeOf(task, base);
        return range ? [{ id: task.id, range }] : [];
      })
      .slice(0, MAX_LOOKED_AT);
    const found: Id[] = [];
    for (let i = 0; i < tasks.length && found.length < MAX_SHOWN; i += AT_ONCE) {
      const group = tasks.slice(i, i + AT_ONCE);
      const changes = await Promise.all(group.map(({ range }) => changedIn(project.rootPath, ...range)));
      group.forEach(({ id }, k) => {
        if (files.some(file => changes[k]!.has(file))) found.push(id);
      });
    }
    return found.slice(0, MAX_SHOWN);
  };
};
