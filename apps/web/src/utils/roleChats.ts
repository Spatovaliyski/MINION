import { agentRoleOf, DIRECT_ROLE, LEAD_ROLE, REVIEWER_ROLE, type Id, type ProjectView, type Role, type RoleChatView, type SessionView } from '@orc/contracts';
import type { TFunction } from 'i18next';
import type { OverviewData } from './liveViews';

/** A role by its title. One that was deleted keeps its name. */
export const titleOf = (roles: readonly Role[], name: string): string => roles.find(role => role.name === name)?.title ?? name;

/** What people call an agent in the middle of a page. The Manager can be renamed like anybody else in the team. */
export const roleNameOf = (roles: readonly Role[], name: string, t: TFunction): string => {
  if (name === DIRECT_ROLE) return t('session.direct');
  if (name === REVIEWER_ROLE) return t('session.reviewer');
  return roles.find(role => role.name === name)?.title ?? (name === LEAD_ROLE ? t('session.lead') : name);
};

/** The Manager's own name. Empty while it is still called by its job. */
export type LeadNaming = { context?: 'named'; name?: string };

/**
 * For the texts that say "the Manager". One with a name of its own is called by that, without "the",
 * so each of them has a second wording that ends in `_named`.
 */
export const leadNaming = (roles: readonly Role[], t: TFunction): LeadNaming => {
  const name = roleNameOf(roles, LEAD_ROLE, t);
  return name === t('session.lead') ? {} : { context: 'named', name };
};

/** Why nobody answers in the conversation with the Manager or another role, if so. */
export const chatStateOf = ({ leadPausedReason, leadWait, roleChats }: ProjectView, role: string): Pick<RoleChatView, 'pausedReason' | 'wait'> =>
  role === LEAD_ROLE ? { pausedReason: leadPausedReason, wait: leadWait } : (roleChats.find(chat => chat.role === role) ?? { pausedReason: null, wait: [] });

export interface RoleChat {
  role: string;
  title: string;
  /** Null while its first message waits for a turn. */
  session: SessionView | null;
  state: 'working' | 'paused' | 'waiting' | 'idle';
  reason: string | null;
}

/** The conversations without a task that go on in a project, but for the Manager's, and fresh reviews: nobody can talk to those, and their task shows them. */
export const roleChatsOf = ({ sessions }: Pick<OverviewData, 'sessions'>, project: ProjectView): RoleChat[] => {
  const open = new Map<string, SessionView>(
    sessions
      .filter(session => session.projectId === project.id && session.endedAt === null && session.taskId === null && !isLeadSession(session, project.id))
      .map(session => [session.role, session]),
  );
  return [...new Set([...open.keys(), ...project.roleChats.map(({ role }) => role)])].filter(role => role !== REVIEWER_ROLE).sort().map(role => {
    const session = open.get(role) ?? null;
    const { pausedReason, wait } = chatStateOf(project, role);
    const title = project.roleChats.find(chat => chat.role === role)?.title ?? role;
    if (session?.runningTurn) return { role, title, session, state: 'working', reason: null };
    if (pausedReason !== null) return { role, title, session, state: 'paused', reason: pausedReason };
    return { role, title, session, state: wait.length > 0 ? 'waiting' : 'idle', reason: wait.map(({ text }) => text).join('\n') || null };
  });
};

/** The Manager's open session of a project. */
export const isLeadSession = (session: SessionView, projectId: Id): boolean =>
  session.projectId === projectId && session.endedAt === null && agentRoleOf(session) === 'lead';
