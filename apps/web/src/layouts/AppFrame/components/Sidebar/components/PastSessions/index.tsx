import { agentRoleOf, REVIEWER_ROLE, type AgentRole, type ProjectView, type Role, type SessionView, type TaskView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useNow } from 'hooks/useNow';
import { useSessionControls } from 'hooks/useSessionControls';
import { Bot, ListChecks, MessageSquare, ScanSearch, Workflow, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAge, formatDateTime } from 'utils/dateFormat';
import { decidesHere } from 'utils/machines';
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

/** Archives all past sessions of a project at once, also those that the list doesn't show. */
function Clear({ project }: { project: ProjectView }) {
  const { t } = useTranslation();
  const { busy, archiveEnded } = useSessionControls();
  const [isAsking, setAsking] = React.useState(false);
  const close = () => setAsking(false);
  return (
    <>
      <button type="button" className={cssClasses.more} aria-label={t('sidebar.clear.name')} onClick={() => setAsking(true)}>
        {t('sidebar.clear.action')}
      </button>
      <Dialog
        open={isAsking}
        title={t('sidebar.clear.title', { project: project.name })}
        onClose={close}
        actions={
          <>
            <Button onClick={close}>{t('sidebar.clear.cancel')}</Button>
            <Button
              kind="primary"
              loading={busy}
              onClick={async () => {
                if (await archiveEnded(project.id)) close();
              }}
            >
              {t('sidebar.clear.action')}
            </Button>
          </>
        }
      >
        <p>{t('sidebar.clear.text')}</p>
      </Dialog>
    </>
  );
}

/** The past sessions of an unfolded project, below its active work, without archived ones. The first ones are no reviews: there is one for each change. */
export function PastSessions({ project, sessions, roles, tasks }: PastSessions.Props) {
  const { t } = useTranslation();
  const [limit, setLimit] = React.useState(FIRST);
  const ended = sessions.filter(session => session.endedAt !== null && session.archivedAt === null);
  if (ended.length === 0) return null;

  const isShort = limit === FIRST;
  const newest = ended
    .filter(({ role }) => !isShort || role !== REVIEWER_ROLE)
    .sort((a, b) => endOf(b) - endOf(a))
    .slice(0, limit);
  const left = ended.length - newest.length;

  return (
    <>
      <li className={cssClasses['past-head']}>
        <span className={cssClasses.label}>{t('sidebar.earlier')}</span>
        {decidesHere(project) && <Clear project={project} />}
      </li>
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
    project: ProjectView;
    /** Of the project's snapshot, which follows the events. */
    sessions: readonly SessionView[];
    roles: readonly Role[];
    tasks: readonly TaskView[];
  }
}
