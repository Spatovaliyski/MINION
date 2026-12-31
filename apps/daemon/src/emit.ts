import { DIRECT_ROLE, OrcError, type EventMap, type EventType, type Id, type Ms, type Reader, type Writer } from '@orc/contracts';

// Views are read inside the transaction, after the change, so an event can't disagree with the database.

export const need = <T>(found: T | null | undefined, what: string): T => {
  if (found === null || found === undefined) throw new OrcError('not_found', `This ${what} does not exist`);
  return found;
};

/** A project that was removed from the app is not there for anybody. */
export const needProject = (read: Reader, id: Id) => {
  const project = need(read.project(id), 'project');
  if (project.archivedAt !== null) throw new OrcError('not_found', 'This project does not exist');
  return project;
};

export const emitProject = (w: Writer, projectId: Id, at: Ms, type: 'project.created' | 'project.updated' = 'project.updated'): void => {
  w.emit({ type, payload: { project: need(w.projectView(projectId), 'project') }, projectId, at });
};

/** The team and the agent that works without it, after either has changed. */
export const emitRoles = (w: Writer, projectId: Id, at: Ms): void => {
  w.emit({ type: 'roles.updated', payload: { projectId, roles: w.roles(projectId), direct: w.role(projectId, DIRECT_ROLE) }, projectId, at });
};

export const emitAccount = (w: Writer, accountId: Id, at: Ms): void => {
  w.emit({ type: 'account.updated', payload: { account: need(w.accountView(accountId), 'account') }, projectId: null, at });
};

export const emitQuota = (w: Writer, accountId: Id, at: Ms): void => {
  const { limitedUntil } = need(w.account(accountId), 'account');
  w.emit({ type: 'quota.updated', payload: { accountId, readings: w.quotaReadings(accountId), limitedUntil }, projectId: null, at });
};

export const emitSession = (w: Writer, sessionId: Id, at: Ms, type: 'session.created' | 'session.updated' = 'session.updated'): void => {
  const session = need(w.sessionView(sessionId), 'session');
  w.emit({ type, payload: { session }, projectId: session.projectId, sessionId, at });
};

/** For events that belong to one transcript. */
export const emitIn = <K extends EventType>(
  w: Writer,
  session: { id: Id; projectId: Id },
  at: Ms,
  type: K,
  payload: EventMap[K],
): number => w.emit({ type, payload, projectId: session.projectId, sessionId: session.id, at });
