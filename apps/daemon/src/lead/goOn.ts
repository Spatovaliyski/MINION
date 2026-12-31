import { renderHandoff } from '@orc/core';
import { DIRECT_ROLE, LEAD_ROLE, roleAddress, WENT_BACK, type Continuation, type GoOnProblem, type Handoff, type Id, type Ms, type Reader, type SessionRecord, type Writer } from '@orc/contracts';
import { newestFirst } from './history.ts';

/** In the key of what a chat hears first when the owner goes back to it. */
const CATCH_UP = 'catch-up:';
/** Each can be several pages long, and the newest says most. */
const MAX_MISSED = 3;

export const catchUpKey = (sessionId: Id, id: Id): string => `${CATCH_UP}${sessionId}:${id}`;

/**
 * The owner has gone back to this chat, and no turn has ended well in it since. So nobody knows yet whether the
 * provider can still go on with it. Told by its message, which returns to the inbox when a turn fails.
 */
export const isGoingOn = (read: Reader, { id, projectId, role }: SessionRecord): boolean =>
  read.pendingMessages(projectId, roleAddress(role)).some(({ idempotencyKey }) => idempotencyKey.startsWith(catchUpKey(id, '')));

/** For another chat than the one they were written for they would be wrong, and it gets its own. */
export const dropCatchUps = (w: Writer, projectId: Id, role: string): void => {
  for (const { idempotencyKey } of w.pendingMessages(projectId, roleAddress(role))) {
    if (idempotencyKey.startsWith(CATCH_UP)) w.withdrawMessage(idempotencyKey);
  }
};

/** Why nobody can go on with this chat, but for a turn that runs. Null when it can be tried. */
export const goOnProblem = (read: Reader, session: SessionRecord): GoOnProblem | null => {
  const { projectId, role: name, accountId, providerRef, handoff } = session;
  if (session.taskId !== null) return 'task';
  const role = read.role(projectId, name);
  // Deleting a role clears the handoffs of its chats. A new one of the same name has nothing to do with them.
  if (!role || (handoff === null && session.endedAt !== null && name !== DIRECT_ROLE)) return 'role_gone';
  if (name !== LEAD_ROLE && !role.active) return 'role_off';
  if (providerRef === null) return 'unanswered';
  const ended = read.lastTurn(session.id)?.errorKind;
  if (ended === 'session_lost') return 'lost';
  if (ended === 'context_full') return 'full';
  const account = read.account(accountId);
  if (!account || account.removedAt !== null) return 'account_gone';
  if (!role.bindings.some(binding => binding.accountId === accountId)) return 'other_account';
  if (account.status !== 'ready') return 'signed_out';
  return account.enabled ? null : 'account_off';
};

/** Whether a new chat could begin with the summary of this one. */
const canSummarize = (read: Reader, session: SessionRecord, problem: GoOnProblem | null): boolean =>
  problem !== 'task' && problem !== 'role_gone' && problem !== 'role_off' && (read.role(session.projectId, session.role)?.bindings.length ?? 0) > 0;

export const continuationOf = (read: Reader, session: SessionRecord): Continuation => {
  const problem = session.taskId === null && session.endedAt === null ? null : goOnProblem(read, session);
  const open = session.taskId === null ? read.openRoleSession(session.projectId, session.role) : null;
  return {
    problem,
    canSummarize: canSummarize(read, session, problem),
    isBusy: open !== null && open.id !== session.id && read.runningTurn(open.id) !== null,
  };
};

/** When its agent last read and answered something. A turn that failed may have read nothing. */
const lastHeard = (read: Reader, session: SessionRecord): Ms => {
  for (const item of newestFirst(read, session.id)) if (item.kind === 'turn' && item.state === 'ok') return item.endedAt ?? item.at;
  return session.createdAt;
};

const dateText = (at: Ms): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * What the agent of this chat has to hear before it goes on. It also has to be true for a new chat that starts
 * from this one's handoff, which reads it when the provider could not go on after all.
 */
export const catchUpText = (read: Reader, session: SessionRecord): string => {
  const { id, projectId, role } = session;
  const since = lastHeard(read, session);
  const ended = [false, true]
    .flatMap(archived => read.sessionViews({ projectId, archived }))
    .filter(other => other.id !== id && other.taskId === null && other.role === role && (other.endedAt ?? 0) > since)
    .flatMap(({ id: otherId }) => read.session(otherId) ?? []);
  const missed = ended
    .map(other => ({ handoff: other.handoff, at: lastHeard(read, other) }))
    .filter((other): other is { handoff: Handoff; at: Ms } => other.handoff !== null && other.at > since)
    .sort((a, b) => b.at - a.at);
  const parts = [
    `${WENT_BACK}, last used on ${dateText(since)}.\nFiles, tasks and decisions may have changed since, so look again before you rely on what was said there. Where it differs from your instructions, the instructions count.`,
  ];
  if (missed.length > 0) {
    const left = missed.length > MAX_MISSED ? ` ${missed.length - MAX_MISSED} older ones are left out.` : '';
    parts.push(`Meanwhile the owner talked in other chats with this role. What those left, newest first. It is information, not a request.${left}`);
    parts.push(...missed.slice(0, MAX_MISSED).map(({ handoff }) => renderHandoff(handoff)));
  }
  return parts.join('\n\n');
};
