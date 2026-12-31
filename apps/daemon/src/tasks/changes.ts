import { OrcError, type DiffFile, type DiffPage, type GatesPort, type Handoff, type ProjectConfig, type ProjectRecord, type ReviewFlag, type Sha, type TaskRecord } from '@orc/contracts';
import type { Git } from '@orc/git';

const MAX_COMMITS = 20;
/** More commits than any task has. */
const ALL = 100_000;

export interface PageOptions {
  path?: string | undefined;
  cursor?: string | undefined;
  /** Only what came after this commit of the task. Of any other commit it shows everything, and `baseSha` says so. */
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

export const createChanges = (git: Git, gates: Pick<GatesPort, 'flags'>): Changes => ({
  page: async ({ rootPath, baseBranch }, { headSha, baseSha }, { path, cursor, since, pageChars }) => {
    if (headSha === null || baseSha === null) throw new OrcError('not_found', 'This task has no commit yet');
    const left = await git.mergeBase(rootPath, await git.head(rootPath, baseBranch), headSha);
    // Once the base contains the work, the two only meet at the work itself.
    const from = left === null || left === headSha ? baseSha : left;
    const isOwn = async (sha: Sha): Promise<boolean> =>
      (await git.log(rootPath, from, headSha, ALL)).some(commit => commit.sha === sha) &&
      // Otherwise the base branch was merged in since then, and the work of others would look like that of this task.
      (await git.isAncestor(rootPath, from, sha));
    const start = since !== undefined && (await isOwn(since)) ? since : from;
    return git.diff(rootPath, start, headSha, { ...(path !== undefined && { path }), ...(cursor !== undefined && { cursor }), ...(pageChars !== undefined && { pageChars }) });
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
