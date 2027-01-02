import type { ApprovalView, Id, PushChoice, TaskAction } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import type { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { DecisionsService } from 'services/Decisions';
import { ProjectsService } from 'services/Projects';

type Outcome = Promise<boolean>;

/**
 * The owner's answers to agents. Each resolves false when it failed, after telling the user.
 * What is decided disappears through the event stream, not through the caller.
 */
export const useDecisions: () => {
  busy: boolean;
  /** `push`: of a merge that is pushed once it has landed, see `choiceOf`. */
  decide: (approval: ApprovalView, decision: DecisionsService.Decision, push?: PushChoice) => Outcome;
  /** Allows a command and always allows it from now on. */
  remember: (approval: ApprovalView) => Outcome;
  answer: (questionId: Id, answer: DecisionsService.Answer) => Outcome;
  /** Several at once. Resolves with those that took their answer, or null when it failed. */
  answerAll: (projectId: Id, answers: { questionId: Id; given: DecisionsService.Answer }[]) => Promise<Id[] | null>;
  releaseHold: (holdId: Id) => Outcome;
  startTesting: (projectId: Id) => Outcome;
  act: (taskId: Id, action: TaskAction) => Outcome;
  /** `role`: the Manager's or another one's conversation. */
  resumeChat: (projectId: Id, role: string) => Outcome;
  startNewChat: (projectId: Id, role: string) => Outcome;
} = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new DecisionsService());
  const [projects] = React.useState(() => new ProjectsService());
  const attempt = async (action: () => Promise<void>, messages?: useErrorToast.Messages) => (await run(action, messages)) !== null;

  return {
    busy,
    decide: (approval, decision, push) => attempt(() => service.decide(approval, decision, push)),
    remember: approval => attempt(() => service.remember(approval)),
    answer: (questionId, answer) => attempt(() => service.answer(questionId, answer), { conflict: 'needs.answered_elsewhere' }),
    answerAll: async (projectId, answers) => (await run(() => service.answerAll(projectId, answers), { conflict: 'needs.answered_elsewhere' }))?.value ?? null,
    releaseHold: holdId => attempt(() => service.releaseHold(holdId)),
    startTesting: projectId => attempt(() => service.startTesting(projectId)),
    act: (taskId, action) => attempt(() => service.act(taskId, action)),
    resumeChat: (projectId, role) => attempt(() => projects.resumeChat(projectId, role)),
    startNewChat: (projectId, role) => attempt(() => projects.startNewChat(projectId, role)),
  };
};
