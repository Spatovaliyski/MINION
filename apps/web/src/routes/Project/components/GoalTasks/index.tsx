import type { Id, Role, TaskView } from '@orc/contracts';
import { TaskState } from 'components/TaskState';
import { useConnection } from 'hooks/useLive';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { paths } from 'utils/paths';
import { titleOf } from 'utils/roleChats';
import type { ShownStatus } from 'utils/taskStatus';
import cssClasses from './GoalTasks.scss';

/** More is a list to read, and the board is the better one. */
const SHOWN = 6;

/** The tasks that the Manager made for a message of the owner, below it: who works on what, and how far that is. */
export function GoalTasks({ projectId, tasks, roles, statusOf }: GoalTasks.Props) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const isAway = useConnection().connection === 'offline';
  const shown = tasks.length > SHOWN ? tasks.slice(0, SHOWN - 1) : tasks;
  const more = tasks.length - shown.length;
  return (
    <ul className={cssClasses.list} aria-label={t('session.goal_tasks')}>
      {shown.map(task => (
        <li key={task.id} className={cssClasses.item}>
          <Link to={linkTo(task.id)} className={cssClasses.task} title={task.title}>
            <TaskState status={statusOf(task)} isIconOnly isStill={isAway} />
            <span className={cssClasses.title}>{task.title}</span>
            <span className={cssClasses.role}>{titleOf(roles, task.role)}</span>
          </Link>
        </li>
      ))}
      {more > 0 && (
        <li>
          <Link to={paths.board(projectId)} className={cssClasses.more}>
            {t('session.goal_more', { count: more })}
          </Link>
        </li>
      )}
    </ul>
  );
}

export namespace GoalTasks {
  export interface Props {
    projectId: Id;
    /** In the order they were made. */
    tasks: readonly TaskView[];
    roles: readonly Role[];
    statusOf: (task: TaskView) => ShownStatus;
  }
}
