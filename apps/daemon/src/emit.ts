import { DIRECT_ROLE, OrcError, type EventMap, type EventType, type Id, type MainState, type Ms, type ProjectRecord, type Reader, type Writer } from '@orc/contracts';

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

/** Why this computer may not change a project. */
const NOT_MAIN: Partial<Record<MainState, string>> = {
  arrived: 'This project came from another computer. Confirm first that it may run here',
  elsewhere: 'Another computer decides about this project. Here it can only be read',
  conflict: 'Two computers claim this project. Choose first which one it belongs to',
};

/** What has gone over already would not have what is changed here now, and the new main would never learn of it. */
const isLeaving = (read: Reader, id: Id): boolean => read.handovers({ projectId: id, open: true }).some(({ direction, state }) => direction === 'out' && (state === 'copying' || state === 'prepared'));
const refusalOf = (read: Reader, { id, mainState }: ProjectRecord): string | undefined =>
  mainState === 'moving' && isLeaving(read, id) ? 'This project is being copied to another computer right now. Stop the move first, or go on there' : NOT_MAIN[mainState];

/** False when `needMainProject` would refuse because of another computer. For work under way, which then leaves everything as it is. */
export const isDecidedHere = (read: Reader, id: Id): boolean => {
  const project = read.project(id);
  return project !== null && refusalOf(read, project) === undefined;
};

/** For everything that changes a project or does something in its name. */
export const needMainProject = (read: Reader, id: Id) => {
  const project = needProject(read, id);
  const refusal = refusalOf(read, project);
  if (refusal !== undefined) throw new OrcError('rule_broken', refusal);
  return project;
};

/**
 * For what happens by itself, such as a timer: nobody would read an error. While the project moves to another main nothing new
 * starts either, though its owner can still change it.
 */
export const startsHere = (read: Reader, id: Id): boolean => {
  const project = read.project(id);
  return project !== null && project.archivedAt === null && project.mainState === 'here';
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
