import type { ApprovalView, Id, PushChoice, QuestionAnswer, TaskAction } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** What only the owner can decide. The results arrive through the event stream. */
export class DecisionsService extends HttpClient {
  /**
   * A merge or a push is decided for the commit that was on screen, so a newer one fails with `stale`.
   * `push`: of a merge, what was shown to go online after it.
   */
  async decide({ id, detail }: ApprovalView, decision: DecisionsService.Decision, push?: PushChoice): Promise<void> {
    const headSha = detail.kind === 'merge' || detail.kind === 'push' ? detail.headSha : undefined;
    await this.call('decideApproval', { params: { id }, body: { decision, headSha, push } });
  }

  /** Allows it, and the same command from now on in this project. The PC only. */
  async remember(approval: ApprovalView): Promise<void> {
    await this.call('decideApproval', { params: { id: approval.id }, body: { decision: 'allow', remember: true } });
  }

  async answer(questionId: Id, answer: DecisionsService.Answer): Promise<void> {
    await this.call('answerQuestion', { params: { id: questionId }, body: answer });
  }

  /** Several at once, for one project. Resolves with the questions that took their answer: others had one already. */
  async answerAll(projectId: Id, answers: { questionId: Id; given: DecisionsService.Answer }[]): Promise<Id[]> {
    return (await this.call('answerQuestions', { params: { id: projectId }, body: { answers } })).answered;
  }

  async releaseHold(holdId: Id): Promise<void> {
    await this.call('releaseHold', { params: { id: holdId } });
  }

  /** Keeps every worker of the project still for an hour. Ends by itself. */
  async startTesting(projectId: Id): Promise<void> {
    await this.call('createHold', { body: { kind: 'owner_testing', projectId } });
  }

  async act(taskId: Id, action: TaskAction): Promise<void> {
    await this.call('taskAction', { params: { id: taskId }, body: action });
  }
}

export namespace DecisionsService {
  export type Decision = 'allow' | 'deny';
  /** Options by their label, the owner's own words, or both. */
  export type Answer = QuestionAnswer;
}
