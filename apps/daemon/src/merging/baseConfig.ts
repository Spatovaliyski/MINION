import type { Id, Sha } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitProject, isDecidedHere, needProject } from '../emit.ts';
import { summaryOf, type ConfigReader, type ReadConfig } from '../projects/projectConfig.ts';

/** The rules as they were at one commit of the base branch. */
export type ReadBase = (projectId: Id, base: Sha) => Promise<ReadConfig>;

/** Also keeps what the pages show about the file up to date, because every merge can change it. */
export const createBaseReader =
  ({ store, clock }: Core, readConfig: ConfigReader): ReadBase =>
  async (projectId, base) => {
    const { rootPath } = needProject(store.read, projectId);
    // Asked for the commit and not for the branch, which can move at any moment.
    const found = await readConfig({ rootPath, baseBranch: base });
    const summary = JSON.stringify(summaryOf(found));
    store.tx(w => {
      if (JSON.stringify(needProject(w, projectId).config) === summary || !isDecidedHere(w, projectId)) return;
      w.updateProject(projectId, { config: summaryOf(found) });
      emitProject(w, projectId, clock());
    });
    return found;
  };
