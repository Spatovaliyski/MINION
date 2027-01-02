import { LEAD_ROLE, type EventType, type Id, type Reader, type WaitReason } from '@orc/contracts';
import { startsHere } from '../emit.ts';

/** Waits that end by themselves in a moment. With any other the Manager can't work. */
const MOMENTARY: ReadonlySet<WaitReason['code']> = new Set<WaitReason['code']>(['batching', 'slots', 'backoff']);

/** After one of these, `isLeadAble` can say something else. */
export const LEAD_ABLE_EVENTS = ['lead.wait', 'lead.paused', 'project.updated', 'project.removed', 'roles.updated'] as const satisfies readonly EventType[];

/** Whether the Manager is at work at all, as far as the app knows. Otherwise nobody waits for it. */
export const isLeadAble = (read: Reader, projectId: Id): boolean => {
  const project = read.project(projectId);
  const role = read.role(projectId, LEAD_ROLE);
  return project !== null && startsHere(read, projectId) && project.leadPausedReason === null && project.leadWait.every(({ code }) => MOMENTARY.has(code)) && role !== null && role.active && role.bindings.length > 0;
};
