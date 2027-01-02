import { agentRoleOf, REVIEWER_ROLE, type AgentRole, type Id, type Role, type SessionView, type TaskView } from '@orc/contracts';
import { useArchivedSessions } from 'hooks/useArchivedSessions';
import { useNow } from 'hooks/useNow';
import { Bot, ListChecks, MessageSquare, ScanSearch, Workflow, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAge, formatDateTime } from 'utils/dateFormat';
import { roleNameOf } from 'utils/roleChats';
import cssClasses from '../../Sidebar.scss';
import { SessionRow } from '../SessionRow';

/** So few that the active work above stays the main thing. */
const FIRST = 5;
/** A project can have hundreds. */
const STEP = 20;
const TICK_MS = 60_000;

const ICONS: Record<AgentRole, LucideIcon> = { lead: Workflow, direct: Bot, adviser: MessageSquare, worker: ListChecks, reviewer: ScanSearch };

const endOf = ({ endedAt, archivedAt, createdAt }: SessionView) => endedAt ?? archivedAt ?? createdAt;

interface ListProps {
  sessions: readonly SessionView[];
  roles: readonly Role[];
  tasks: readonly TaskView[];
  onArchived?: (() => void) | undefined;
}

/** Sessions that are over, each with what it was about, who it was with and when it ended. */
export function PastList({ sessions, roles, tasks, onArchived }: ListProps) {
  const { t } = useTranslation();
  const now = useNow(TICK_MS);
  return sessions.map(session => {
    const Icon = ICONS[agentRoleOf(session)];
    const title = tasks.find(task => task.id === session.taskId)?.title ?? session.title;
    const who = roleNameOf(roles, session.role, t);
    const about = [who, ...(session.archivedAt === null ? [] : [t('sidebar.archived')])];
    return (
      <SessionRow
        key={session.id}
        session={session}
        title={title}
        note={[...about, formatAge(endOf(session), now)].join(' · ')}
        hint={[title, [...about, t('sidebar.ended_at', { time: formatDateTime(endOf(session)) })].join(' · ')].join('\n')}
        icon={<Icon size={14} strokeWidth={1.75} aria-hidden />}
        onArchived={onArchived}
      />
    );
  });
}

/** The past sessions of an unfolded project, below its active work. The first ones are never archived ones, and no reviews: there is one for each change. */
export function PastSessions({ projectId, sessions, roles, tasks }: PastSessions.Props) {
  const { t } = useTranslation();
  const [limit, setLimit] = React.useState(FIRST);
  const ended = sessions.filter(session => session.endedAt !== null && session.archivedAt === null);
  // Archiving one takes it out of the live ones, and restoring brings it back.
  const read = useArchivedSessions(projectId, ended.map(({ id }) => id).join());
  const archived = read.filter(({ id }) => !sessions.some(session => session.id === id));
  const total = ended.length + archived.length;
  if (total === 0) return null;

  const isShort = limit === FIRST;
  const newest = (isShort ? ended.filter(({ role }) => role !== REVIEWER_ROLE) : [...ended, ...archived]).sort((a, b) => endOf(b) - endOf(a)).slice(0, limit);
  const left = total - newest.length;

  return (
    <>
      <li className={cssClasses.label}>{t('sidebar.earlier')}</li>
      <PastList sessions={newest} roles={roles} tasks={tasks} />
      {left > 0 && (
        <li className={cssClasses.row}>
          <button type="button" className={cssClasses.more} onClick={() => setLimit(current => (current === FIRST ? STEP : current + STEP))}>
            {t('sidebar.more', { number: left })}
          </button>
        </li>
      )}
      {!isShort && (
        <li className={cssClasses.row}>
          <button type="button" className={cssClasses.more} onClick={() => setLimit(FIRST)}>
            {t('sidebar.fewer')}
          </button>
        </li>
      )}
    </>
  );
}

export namespace PastSessions {
  export interface Props {
    projectId: Id;
    /** Of the project's snapshot, which follows the events. */
    sessions: readonly SessionView[];
    roles: readonly Role[];
    tasks: readonly TaskView[];
  }
}
