import { LEAD_ROLE, type ApprovalMode, type Autonomy, type Away, type ChangedTree, type CloneView, type FirstCommitPreview, type Id, type FileTree, type FoundInFiles, type NewTeam, type OpenEntry, type OpeningView, type ProjectMode, type ProjectUsage, type ProjectView, type PushChoice, type PushView, type RouteInput, type SavedFile, type SessionView, type Sha, type ShownFile, type SymbolPlace } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** Git reads every file of the folder for these, which takes longer than other requests may. */
const LOOK_TIMEOUT_MS = 2 * 60_000;
const COMMIT_TIMEOUT_MS = 15 * 60_000;

export class ProjectsService extends HttpClient {
  /** `rootPath` is a folder on the PC, anywhere inside the repository. */
  add(project: ProjectsService.NewProject): Promise<ProjectView> {
    return this.call('addProject', { body: project });
  }

  /** Changes nothing. Refused like `add`, for what is known without adding it. */
  check(folder: ProjectsService.Folder): Promise<ProjectsService.FoundFolder> {
    return this.call('checkFolder', { body: folder });
  }

  /** Only starts it. Ask `clone` how it goes. */
  startClone(clone: ProjectsService.NewClone): Promise<CloneView> {
    return this.call('startClone', { body: clone });
  }

  /** The clone that runs, or how the latest one ended, and a folder that the next one could go into. */
  clone(): Promise<{ clone: CloneView | null; parent: string }> {
    return this.call('getClone');
  }

  /** Stops this one and deletes what it fetched, or forgets it when it has ended. Never another one. */
  async stopClone(id: Id): Promise<void> {
    await this.call('stopClone', { params: { id } });
  }

  previewFirstCommit(rootPath: string): Promise<FirstCommitPreview> {
    return this.call('previewFirstCommit', { body: { rootPath } }, { timeoutMs: LOOK_TIMEOUT_MS });
  }

  async makeFirstCommit(commit: ProjectsService.FirstCommit): Promise<void> {
    await this.call('makeFirstCommit', { body: commit }, { timeoutMs: COMMIT_TIMEOUT_MS });
  }

  /** Sessions that have ended, archived or not, newest first. Open ones come with the overview. */
  async earlierSessions(projectId: Id, q?: string): Promise<SessionView[]> {
    const read = async (archived: boolean) =>
      (await this.call('listSessions', { params: { id: projectId }, query: { archived, q: q || undefined } })).sessions;
    const all = (await Promise.all([read(false), read(true)])).flat();
    return [...new Map(all.map(session => [session.id, session])).values()]
      .filter(session => session.endedAt !== null || session.archivedAt !== null)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Archives all that have ended. Searching still finds them. */
  async archiveEndedSessions(projectId: Id): Promise<void> {
    await this.call('archiveEndedSessions', { params: { id: projectId } });
  }

  /** All files of the project, or of the work of a task. */
  files(projectId: Id, taskId?: Id): Promise<FileTree> {
    return this.call('projectFiles', { params: { id: projectId }, query: { taskId } }, { timeoutMs: LOOK_TIMEOUT_MS });
  }

  /** `tree`: the one it was found in. */
  readFile(projectId: Id, query: { taskId?: Id; tree?: Sha; path: string }): Promise<ShownFile> {
    return this.call('projectFile', { params: { id: projectId }, query });
  }

  saveFile(projectId: Id, body: RouteInput<'saveFile'>['body']): Promise<SavedFile> {
    return this.call('saveFile', { params: { id: projectId }, body });
  }

  /** An empty file, and all files with it. Git reads the whole folder again for that. */
  makeFile(projectId: Id, body: RouteInput<'makeFile'>['body']): Promise<ChangedTree> {
    return this.call('makeFile', { params: { id: projectId }, body }, { timeoutMs: LOOK_TIMEOUT_MS });
  }

  renameFile(projectId: Id, body: RouteInput<'renameFile'>['body']): Promise<ChangedTree> {
    return this.call('renameFile', { params: { id: projectId }, body }, { timeoutMs: LOOK_TIMEOUT_MS });
  }

  /** The next one with the same `reader` ends it. */
  searchFiles(projectId: Id, query: RouteInput<'searchFiles'>['query'], signal: AbortSignal): Promise<FoundInFiles> {
    return this.call('searchFiles', { params: { id: projectId }, query }, { signal, timeoutMs: LOOK_TIMEOUT_MS });
  }

  /** Where the index has something of this name. */
  symbol(projectId: Id, name: string): Promise<SymbolPlace[]> {
    return this.call('projectSymbol', { params: { id: projectId }, query: { name } });
  }

  async rename(projectId: Id, name: string): Promise<void> {
    await this.call('updateProject', { params: { id: projectId }, body: { name } });
  }

  /** Who answers in its chat. What the other side has begun goes on. */
  async setMode(projectId: Id, mode: ProjectMode): Promise<void> {
    await this.call('updateProject', { params: { id: projectId }, body: { mode } });
  }

  /** The PC only. Counts from the next turn of each agent. */
  async setApprovalMode(projectId: Id, mode: ApprovalMode): Promise<void> {
    await this.call('setApprovalMode', { params: { id: projectId }, body: { mode } });
  }

  /** Approvals, merging and review in one. From another device only `ask`. */
  async setAutonomy(projectId: Id, level: Autonomy): Promise<void> {
    await this.call('setAutonomy', { params: { id: projectId }, body: { level } });
  }

  /** What was decided and merged without the owner since then. */
  away(projectId: Id, since: number): Promise<Away> {
    return this.call('away', { params: { id: projectId }, query: { since } });
  }

  /** The PC only. What of a project, or with `taskId` of that task, its own programs can open. */
  opening(projectId: Id, taskId?: Id): Promise<OpeningView> {
    return this.call('getOpening', { params: { id: projectId }, query: { taskId } });
  }

  /** The PC only. Names what to open and never where it is: the daemon looks that up. */
  async open(projectId: Id, entry: OpenEntry, taskId?: Id): Promise<void> {
    await this.call('openProject', { params: { id: projectId }, body: { entry, taskId } });
  }

  /** Takes the project out of the app. The repository stays. */
  async remove(id: Id): Promise<void> {
    await this.call('removeProject', { params: { id } });
  }

  usage(projectId: Id): Promise<ProjectUsage> {
    return this.call('projectUsage', { params: { id: projectId } });
  }

  /** What is merged but not on the remote yet. Git reads it anew each time. */
  waitingPush(projectId: Id): Promise<PushView> {
    return this.call('getPush', { params: { id: projectId } });
  }

  /** Only starts it, for exactly what `choice` names. How it goes is in the next `waitingPush`. */
  push(projectId: Id, choice: PushChoice): Promise<PushView> {
    return this.call('push', { params: { id: projectId }, body: choice });
  }

  /** The conversation with the Manager or another role goes on after a pause. */
  async resumeChat(projectId: Id, role: string): Promise<void> {
    if (role === LEAD_ROLE) await this.call('resumeLead', { params: { id: projectId } });
    else await this.call('resumeRole', { params: { id: projectId, name: role } });
  }

  /** Ends its session. The next message starts a new one from the handoff. */
  async startNewChat(projectId: Id, role: string): Promise<void> {
    if (role === LEAD_ROLE) await this.call('newLeadSession', { params: { id: projectId } });
    else await this.call('newRoleSession', { params: { id: projectId, name: role } });
  }
}

export namespace ProjectsService {
  export type Folder = { rootPath: string; baseBranch?: string };
  /** The repository's own folder, and the branch that work would start from. */
  export type FoundFolder = { rootPath: string; branch: string };
  /** At most one of `copyTeamFrom` and `team`. With neither, it gets the standard team. */
  export type NewProject = { rootPath: string; name?: string; baseBranch?: string; copyTeamFrom?: Id; team?: NewTeam; acceptRunsApp?: true };
  /** A new folder `name` is made inside `parent`. */
  export type NewClone = { address: string; parent: string; name: string };
  /** `fingerprint` of the preview that the owner said yes to. */
  export type FirstCommit = { rootPath: string; fingerprint: string; includeLarge: boolean };
}
