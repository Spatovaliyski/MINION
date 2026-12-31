import type { CommandRule, Id, MergePolicy, ProjectConfig, PushPolicy } from '@orc/contracts';
import { HttpClient } from 'utils/http';

export class ProjectSettingsService extends HttpClient {
  async update(id: Id, change: ProjectSettingsService.Change): Promise<void> {
    await this.call('updateProject', { params: { id }, body: change });
  }

  /** The PC only. Replaces the list. */
  async setCopyFiles(id: Id, files: string[]): Promise<void> {
    await this.call('setCopyFiles', { params: { id }, body: { files } });
  }

  /** The PC only. Ignored files a new worktree might need. */
  async copyFileCandidates(id: Id): Promise<string[]> {
    return (await this.call('copyFileCandidates', { params: { id } })).files;
  }

  /** minion.json as it is on the base branch now. */
  config(id: Id): Promise<ProjectSettingsService.Config> {
    return this.call('projectConfig', { params: { id } });
  }

  /** The commands that run without asking, newest first. */
  async commandRules(id: Id): Promise<CommandRule[]> {
    return (await this.call('listCommandRules', { params: { id } })).rules;
  }

  /** Takes a rule id, not a project id. */
  async deleteCommandRule(ruleId: Id): Promise<void> {
    await this.call('deleteCommandRule', { params: { id: ruleId } });
  }
}

export namespace ProjectSettingsService {
  export type Change = { name?: string; mergePolicy?: MergePolicy; pushPolicy?: PushPolicy; leadReviews?: boolean; maxTurnsPerHour?: number };
  export type Config = { found: boolean; config: ProjectConfig | null; error: string | null };
}
