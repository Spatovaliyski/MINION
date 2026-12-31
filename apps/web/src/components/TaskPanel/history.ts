import type { GateRunView, Id, MessageView, Ms, SessionView, TaskDetail, TaskView } from '@orc/contracts';

/** One thing that happened to a task. */
export type HistoryEntry = { key: string; at: Ms } & (
  | { kind: 'created' }
  | { kind: 'started'; session: SessionView }
  | { kind: 'check'; run: GateRunView }
  | { kind: 'message'; message: MessageView }
  | { kind: 'merged' | 'accepted' | 'closed' | 'cancelled' }
);

/**
 * What is known about the past of a task, newest first. The daemon sends no list of its states
 * with their times, so this is put together from the things that have a time.
 */
export const taskHistory = (task: TaskView, detail: Pick<TaskDetail, 'messages'>, sessions: readonly SessionView[], gateRuns: readonly GateRunView[]): HistoryEntry[] =>
  [
    { key: 'created', at: task.createdAt, kind: 'created' as const },
    ...sessions.map(session => ({ key: `session:${session.id}`, at: session.createdAt, kind: 'started' as const, session })),
    ...gateRuns.map(run => ({ key: `run:${run.id}`, at: run.endedAt ?? run.startedAt, kind: 'check' as const, run })),
    ...detail.messages.map(message => ({ key: `message:${message.id}`, at: message.createdAt, kind: 'message' as const, message })),
    // Nothing changes a finished task any more, so its last change is its end.
    ...(task.state === 'merged' || task.state === 'accepted' || task.state === 'closed' || task.state === 'cancelled' ? [{ key: 'end', at: task.updatedAt, kind: task.state }] : []),
  ].sort((a, b) => b.at - a.at);

/** The live rows replace the ones that were read with the detail. */
export const merge = <T extends { id: Id }>(read: readonly T[], live: readonly T[]): T[] => [
  ...new Map([...read, ...live].map(row => [row.id, row])).values(),
];
