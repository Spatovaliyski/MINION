import { UPLOAD_TIMEOUT_MS, type DiffPage, type GateRunView, type Id, type ReviewFlag, type TaskDetail, type TaskKind, type TaskView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

export class TasksService extends HttpClient {
  /** Everything about one task. The event stream only carries its short form. */
  detail(taskId: Id): Promise<TaskDetail> {
    return this.call('getTask', { params: { id: taskId } });
  }

  create(projectId: Id, task: TasksService.NewTask): Promise<TaskView> {
    return this.call('createTask', { params: { id: projectId }, body: task }, task.pictures && { timeoutMs: UPLOAD_TIMEOUT_MS });
  }

  /** Replaces the whole list. */
  async setDependencies(taskId: Id, dependsOn: Id[]): Promise<void> {
    await this.call('updateTask', { params: { id: taskId }, body: { dependsOn } });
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

  /** The end of what a check printed. */
  gateLog(runId: Id): Promise<TasksService.GateLog> {
    return this.call('gateRunLog', { params: { id: runId } });
  }
}

export namespace TasksService {
  export type NewTask = { title: string; role: string; kind?: TaskKind; brief: string; acceptance: string; dependsOn?: Id[]; model?: string; effort?: string; leadReviews?: boolean; pictures?: string[] };
  export type Diff = DiffPage & { flags: ReviewFlag[] };
  export type GateLog = { run: GateRunView; lines: string[]; truncated: boolean };
}
