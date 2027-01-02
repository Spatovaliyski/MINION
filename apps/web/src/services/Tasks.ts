import { UPLOAD_TIMEOUT_MS, type DiffPage, type GateRunView, type Id, type NewVideo, type ReviewFlag, type TaskDetail, type TaskKind, type TaskView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

export class TasksService extends HttpClient {
  /** Everything about one task. The event stream only carries its short form. */
  detail(taskId: Id): Promise<TaskDetail> {
    return this.call('getTask', { params: { id: taskId } });
  }

  create(projectId: Id, task: TasksService.NewTask): Promise<TaskView> {
    return this.call('createTask', { params: { id: projectId }, body: task }, (task.pictures ?? task.video) && { timeoutMs: UPLOAD_TIMEOUT_MS });
  }

  /** Replaces the whole list. */
  async setDependencies(taskId: Id, dependsOn: Id[]): Promise<void> {
    await this.call('updateTask', { params: { id: taskId }, body: { dependsOn } });
  }

  /** Into the backlog, where nothing starts it, or out of it. */
  async setBacklog(taskId: Id, backlog: boolean): Promise<void> {
    await this.call('updateTask', { params: { id: taskId }, body: { backlog } });
  }

  /** Where it runs: THIS_COMPUTER or a helper of the project. Null: as the project. Only before it has begun. */
  async setPlace(taskId: Id, runsOn: Id | null): Promise<void> {
    await this.call('updateTask', { params: { id: taskId }, body: { runsOn } });
  }

  /** Takes ended tasks off the board, or puts them back. Without `taskIds` all of them. Resolves with how many. */
  async clear(projectId: Id, cleared: boolean, taskIds?: Id[]): Promise<number> {
    return (await this.call('clearTasks', { params: { id: projectId }, body: { cleared, taskIds } })).count;
  }

  /** Who reviews this task, see `useReviewChoice`. */
  async setLeadReviews(taskId: Id, leadReviews: boolean): Promise<void> {
    await this.call('updateTask', { params: { id: taskId }, body: { leadReviews } });
  }

  /** Whether the Manager may push the work of this task once without asking. */
  async setMayPush(taskId: Id, allowed: boolean): Promise<void> {
    await this.call('taskAction', { params: { id: taskId }, body: { action: 'allow_push', allowed } });
  }

  /** `files` is always complete; `patch` is one page. Every page belongs to the same commit, or the call fails with `stale`. */
  diff(taskId: Id, query: { path?: string; cursor?: string }): Promise<TasksService.Diff> {
    return this.call('taskDiff', { params: { id: taskId }, query });
  }

  /** What its agent has changed so far, handed in or not. Its `headSha` is no commit, so nothing of it can be approved. */
  work(taskId: Id, query: { path?: string; cursor?: string }): Promise<DiffPage> {
    return this.call('taskWork', { params: { id: taskId }, query });
  }

  /** The end of what a check printed. */
  gateLog(runId: Id): Promise<TasksService.GateLog> {
    return this.call('gateRunLog', { params: { id: runId } });
  }
}

export namespace TasksService {
  export type NewTask = { title: string; role: string; kind?: TaskKind; brief: string; acceptance: string; dependsOn?: Id[]; model?: string; effort?: string; leadReviews?: boolean; backlog?: boolean; runsOn?: Id; pictures?: string[]; video?: NewVideo };
  export type Diff = DiffPage & { flags: ReviewFlag[] };
  export type GateLog = { run: GateRunView; lines: string[]; truncated: boolean };
}
