import { DIRECT_ROLE, type Handoff, type Id, type Ms, type Reader, type Writer } from '@orc/contracts';
import { emitProject, emitSession, needProject } from '../emit.ts';
import { endTaskSession } from '../tasks/steps.ts';

/** What the conversations of a project without a task go on from elsewhere, by their id. */
export type HandoffsOf = (read: Reader, projectId: Id, at: Ms) => ReadonlyMap<Id, Handoff>;

/**
 * Another computer decides about the project from here on. In one transaction with what proves it: the board and the chats stay as a copy to
 * read, and nothing is left that could still start, merge, push or call a tool. Jobs on helpers end, so look after them next.
 */
export const stepDown = (w: Writer, projectId: Id, { machineId, epoch }: { machineId: Id; epoch: number }, handoffsOf: HandoffsOf, at: Ms): void => {
  for (const job of w.openRemoteJobs({ direction: 'out', projectId })) w.endRemoteJob(job.machineId, job.id, 'cancelled', at);
  const handoffs = handoffsOf(w, projectId, at);
  for (const name of new Set([...w.roles(projectId).map(role => role.name), DIRECT_ROLE])) {
    const session = w.openRoleSession(projectId, name);
    // A chat that still runs ends by itself, and can do nothing here any more.
    if (!session || w.runningTurn(session.id)) continue;
    const handoff = handoffs.get(session.id);
    w.updateSession(session.id, { endedAt: at, tokenHash: null, ...(handoff && { handoff }) });
    emitSession(w, session.id, at);
  }
  for (const { id } of w.tasks({ projectId })) {
    const session = w.openTaskSession(id);
    if (session && !w.runningTurn(session.id)) endTaskSession(w, id, at);
  }
  // Nobody can answer these here any more. Whoever decides now asks again.
  for (const { id } of w.pendingApprovals({ projectId })) {
    if (w.resolveApproval(id, 'expired', at)) w.emit({ type: 'approval.resolved', payload: { approvalId: id, status: 'expired' }, projectId, at });
  }
  w.savePush(projectId, { id: null, choice: null, by: null, state: 'idle', attempts: 0, notBefore: null, failure: null, due: null });
  w.releaseHelpers(projectId, needProject(w, projectId).mainEpoch, at);
  w.setProjectMain(projectId, { state: 'elsewhere', machineId, epoch });
  emitProject(w, projectId, at);
};
