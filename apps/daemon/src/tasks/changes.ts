import { OrcError, type DiffFile, type DiffPage, type GatesPort, type Handoff, type Log, type ProjectConfig, type ProjectRecord, type ReviewFlag, type Sha, type TaskRecord } from '@orc/contracts';
import type { Git } from '@orc/git';
import { describeError } from '../log.ts';

const MAX_COMMITS = 20;
/** More commits than any task has. */
const ALL = 100_000;

export interface PageOptions {
  path?: string | undefined;
  cursor?: string | undefined;
  /**
   * Only what came after this commit of the task, without what the base branch brought in since. What a worker resolved shows as a
   * change of the conflict it got. Of any other commit it shows everything, and `baseSha` says so.
   */
  since?: Sha | undefined;
  pageChars?: number | undefined;
}

/** What a task changed, always from the commits on its branch and never from what an agent says. */
export interface Changes {
  /** From where the branch left the base. `not_found` while the task has no commit. */
  page(project: ProjectRecord, task: TaskRecord, options: PageOptions): Promise<DiffPage>;
  /** For the owner's attention. Needs the whole diff, however long it is. */
  flags(project: ProjectRecord, from: Sha, to: Sha, config: ProjectConfig): Promise<ReviewFlag[]>;
  facts(project: ProjectRecord, task: TaskRecord): Promise<{ commits: Handoff['commits']; files: DiffFile[] }>;
}

/** Where a task began: with it, a page shows what the task did and not what came into the base branch. */
export const startOf = async (git: Pick<Git, 'head' | 'mergeBase'>, { rootPath, baseBranch }: ProjectRecord, headSha: Sha, baseSha: Sha): Promise<Sha> => {
  const left = await git.mergeBase(rootPath, await git.head(rootPath, baseBranch), headSha);
  // Once the base contains the work, the two only meet at the work itself.
  return left === null || left === headSha ? baseSha : left;
};

export const createChanges = (git: Git, gates: Pick<GatesPort, 'flags'>, log: Log): Changes => ({
  page: async (project, { headSha, baseSha }, { path, cursor, since, pageChars }) => {
    if (headSha === null || baseSha === null) throw new OrcError('not_found', 'This task has no commit yet');
    const { rootPath } = project;
    const from = await startOf(git, project, headSha, baseSha);
    /** Where `since` would be if it had got the same base branch. Null when it is none of this task. */
    const sameStart = async (sha: Sha): Promise<Sha | null> => {
      if (!(await git.log(rootPath, from, headSha, ALL)).some(commit => commit.sha === sha)) return null;
      if (await git.isAncestor(rootPath, from, sha)) return sha;
      try {
        return (await git.joinTree(rootPath, sha, from)).tree;
      } catch (error) {
        // Such as a Git that is too old for it. Then it shows everything.
        log('warn', 'The changes since a commit could not be worked out', describeError(error));
        return null;
      }
    };
    const start = since === undefined ? null : await sameStart(since);
    const page = await git.diff(rootPath, start ?? from, headSha, { ...(path !== undefined && { path }), ...(cursor !== undefined && { cursor }), ...(pageChars !== undefined && { pageChars }) });
    return start === null ? page : { ...page, baseSha: since as Sha };
  },
  flags: async ({ rootPath }, from, to, config) => {
    let page = await git.diff(rootPath, from, to);
    let patch = page.patch;
    while (page.nextCursor !== null) {
      page = await git.diff(rootPath, from, to, { cursor: page.nextCursor });
      patch += page.patch;
    }
    return gates.flags(page.files, patch, config);
  },
  facts: async ({ rootPath }, { headSha, baseSha }) => {
    if (headSha === null || baseSha === null) return { commits: [], files: [] };
    const [commits, { files }] = await Promise.all([git.log(rootPath, baseSha, headSha, MAX_COMMITS), git.diff(rootPath, baseSha, headSha)]);
    return { commits, files };
  },
});
