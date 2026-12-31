import { contactsOf, isOwnersRole, type AccountView, type Id, type Ms, type Role, type TaskView } from '@orc/contracts';
import { AccountLine } from 'components/AccountLine';
import { Elapsed } from 'components/Elapsed';
import { TaskState } from 'components/TaskState';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { useSystem } from 'hooks/useSystem';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import { ownerNeed } from 'utils/ownerNeed';
import { paths } from 'utils/paths';
import { cardLines, lineText, taskLine, workingSince } from 'utils/taskLine';
import { taskStatus } from 'utils/taskStatus';
import cssClasses from './RoleCard.scss';

/** More than that is a list to read, and the board is the better one. */
const TASKS_SHOWN = 3;

/** One role of the team with what it is busy with. */
export function RoleCard({ projectId, role, tasks, account, views, now }: RoleCard.Props) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const navigate = useNavigate();
  // The page around it keeps the numbers fresh.
  const system = useSystem();
  const contacts = contactsOf(role, views.roles);

  return (
    <Card className={cssClasses.card} data-role={role.name}>
      <div className={cssClasses.head}>
        <div className={cssClasses.title}>
          <h3 className={cssClasses.name}>{role.title}</h3>
          {isOwnersRole(role) && <Badge>{t('teamMap.reports_to_you')}</Badge>}
        </div>
        <AccountLine account={account} choice={role.bindings.find(binding => binding.accountId === account?.id)} variant="compact" />
        {!account && (
          <Button size="sm" className={cssClasses.choose} onClick={() => void navigate(paths.team(projectId))}>
            {t('teamMap.choose_account')}
          </Button>
        )}
        {contacts.length > 0 && <p className={cssClasses.muted}>{t('teamMap.contacts', { names: contacts.map(({ title }) => title).join(', ') })}</p>}
      </div>
      {tasks.length > 0 && (
        <ul className={cssClasses.tasks}>
          {tasks.slice(0, TASKS_SHOWN).map(task => {
            const need = ownerNeed(task, views);
            const since = !need && task.state === 'running' ? workingSince(task, views.sessions) : null;
            return (
              <li key={task.id} className={cssClasses.task}>
                <Link to={linkTo(task.id)} className={cssClasses.link}>
                  {task.title}
                </Link>
                <div className={cssClasses.status}>
                  <TaskState status={need ? 'needs_you' : taskStatus(task)} />
                  {since !== null && <Elapsed since={since} label={t('board.working_for')} inMinutes />}
                </div>
                {cardLines(taskLine(task, need, views, system, now)).map(line => (
                  <p key={lineText(line, t)} className={cssClasses.line}>
                    {lineText(line, t)}
                  </p>
                ))}
              </li>
            );
          })}
        </ul>
      )}
      {tasks.length > TASKS_SHOWN && (
        <Link to={paths.board(projectId)} className={cssClasses.row}>
          {t('teamMap.more', { count: tasks.length - TASKS_SHOWN })}
        </Link>
      )}
      {/* One without an account has said above why nothing happens. */}
      {account && tasks.length === 0 && <p className={cssClasses.row}>{t('teamMap.idle')}</p>}
    </Card>
  );
}

export namespace RoleCard {
  export interface Props {
    projectId: Id;
    role: Role;
    /** The open ones, those that matter most first. */
    tasks: readonly TaskView[];
    /** The one at work, otherwise the role's first choice. */
    account?: AccountView;
    /** The project's views, for what each task waits for. */
    views: ProjectData;
    now: Ms;
  }
}
