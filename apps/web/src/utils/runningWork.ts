import { LEAD_ROLE, type HandoverView, type Id, type SessionView, type TaskView } from '@orc/contracts';
import type { OverviewData } from './liveViews';

/** A piece of work that a move of its project waits for. */
export interface RunningWork {
  key: string;
  /** Of its task. Null for a conversation, which `role` names. */
  title: string | null;
  role: string;
  isLead: boolean;
  /** To pause it. Null while no agent works on it, such as during checks. */
  sessionId: Id | null;
  /** The helper it runs on. */
  machineId: Id | undefined;
}

const workOf = (session: SessionView, task: TaskView | undefined): RunningWork => ({
  key: session.id,
  title: task?.title ?? null,
  role: session.role,
  isLead: session.taskId === null && session.role === LEAD_ROLE,
  sessionId: session.id,
  machineId: task?.machineId,
});

/** What agents do in a project right now, on this computer and on helpers, and what else a move that goes on waits for. */
export const runningWork = ({ sessions, tasks }: Pick<OverviewData, 'sessions' | 'tasks'>, projectId: Id, waitsFor: HandoverView['waitsFor'] = []): RunningWork[] => {
  const running = sessions.filter(session => session.projectId === projectId && session.runningTurn !== null);
  return [
    ...running.map(session => workOf(session, tasks.find(({ id }) => id === session.taskId))),
    ...waitsFor
      .filter(({ taskId }) => !running.some(session => session.taskId === taskId))
      .map(({ taskId, title, machineId }) => ({ key: taskId, title, role: '', isLead: false, sessionId: null, machineId })),
  ];
};
