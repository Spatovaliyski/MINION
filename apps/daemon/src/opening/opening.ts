import { OrcError, type Id } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { redact } from '../redact.ts';
import { needTask } from '../tasks/steps.ts';

/**
 * Opens a project, or the folder of a task, in the owner's own programs. The page only says which project and which
 * entry: folders and addresses come from the database and from Git, right before they are used.
 */
export const createOpening = ({ store: { read }, platform }: Core, git: Pick<Git, 'isFolderOf' | 'pagePlace'>): Handlers => {
  /** Null when it is gone, or something else has taken its place. */
  const folderOf = async (projectId: Id, taskId: Id | undefined): Promise<string | null> => {
    const { rootPath } = needProject(read, projectId);
    if (taskId === undefined) return (await git.isFolderOf(rootPath)) ? rootPath : null;
    const task = needTask(read, taskId);
    if (task.projectId !== projectId) throw new OrcError('not_found', 'This task does not exist');
    return task.worktree !== null && (await git.isFolderOf(rootPath, task.worktree)) ? task.worktree : null;
  };

  const pageOf = async (projectId: Id) => {
    const { rootPath, baseBranch } = needProject(read, projectId);
    const page = await git.pagePlace(rootPath, baseBranch);
    // What looks like a secret in the path can't be shown, and so not opened either.
    return page.ok && redact(page.url) !== page.url ? ({ ok: false, problem: 'no_address' } as const) : page;
  };

  return {
    getOpening: async ({ params, query }) => {
      const folder = await folderOf(params.id, query.taskId);
      const page = query.taskId === undefined && folder !== null ? await pageOf(params.id) : null;
      return {
        hasFolder: folder !== null,
        editors: platform.findEditors(),
        page: page?.ok ? { name: page.name, address: page.address } : null,
        pageProblem: page && !page.ok ? page.problem : null,
      };
    },
    openProject: async ({ params, body: { entry, taskId } }) => {
      const folder = await folderOf(params.id, taskId);
      if (folder === null) throw new OrcError('rule_broken', 'This folder is gone, or no longer belongs to the project');
      if (entry === 'page') {
        const page = await pageOf(params.id);
        if (!page.ok) throw new OrcError('rule_broken', 'This project has no page that a browser can open');
        await platform.openUrl(page.url);
      } else {
        await platform.openFolder(folder, entry);
      }
      return { ok: true };
    },
  };
};
