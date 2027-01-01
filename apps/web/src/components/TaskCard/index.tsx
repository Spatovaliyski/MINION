import { MAX_CORRECTIVE_PASSES, type Id, type Ms, type TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { Elapsed } from 'components/Elapsed';
import { MachineMark } from 'components/MachineMark';
import { TaskState } from 'components/TaskState';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, type LinkProps } from 'react-router';
import { lineText, type Line } from 'utils/taskLine';
import type { ShownStatus } from 'utils/taskStatus';
import cssClasses from './TaskCard.scss';

/**
 * A task in one glance: what it is and whose, then how it stands. The whole card opens it, but only
 * its title is announced as the link. A card that needs the owner has a button for that too.
 */
export function TaskCard({ task, to, status, roleTitle, accountName, machineId, notice, lines, dependsOn = [], since = null, action }: TaskCard.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const texts = lines.map(line => lineText(line, t));
  // Only until it is handed in again. Where it stopped for good, the line above says so.
  const isBack = task.lastError !== null && (task.state === 'ready' || task.state === 'running');

  return (
    <article className={classnames(cssClasses.card, action && cssClasses.attention)}>
      <div className={cssClasses.head}>
        <h3 className={cssClasses.heading}>
          <Link to={to} className={cssClasses.title}>
            {task.title}
          </Link>
        </h3>
        <div className={cssClasses.who}>
          <span className={cssClasses.names}>{accountName ? `${roleTitle}, ${accountName}` : roleTitle}</span>
          {task.kind === 'report' && <Badge>{t('task.report')}</Badge>}
          {machineId !== undefined && <MachineMark machineId={machineId} className={cssClasses.machine} />}
        </div>
      </div>
      <div className={cssClasses.state}>
        <div className={cssClasses.status}>
          <TaskState status={status} />
          {since !== null && <Elapsed since={since} label={t(status === 'working' ? 'board.working_for' : 'board.for')} inMinutes />}
        </div>
        {notice && <p className={cssClasses.notice}>{lineText(notice, t)}</p>}
        {texts.map(text => (
          <p key={text} className={cssClasses.line}>
            {text}
          </p>
        ))}
        {dependsOn.length > 0 && <p className={cssClasses.line}>{t('board.depends', { titles: dependsOn.join(', ') })}</p>}
        {task.correctivePasses > 0 && (
          <p className={cssClasses.line}>
            {t(isBack ? 'board.sent_back_why' : 'board.sent_back', { number: task.correctivePasses, max: MAX_CORRECTIVE_PASSES, reason: task.lastError })}
          </p>
        )}
        {action && (
          <Button kind="decision" size="sm" className={cssClasses.action} onClick={() => void navigate(to)}>
            {action}
          </Button>
        )}
      </div>
    </article>
  );
}

export namespace TaskCard {
  export interface Props {
    task: Pick<TaskView, 'kind' | 'title' | 'state' | 'correctivePasses' | 'lastError'>;
    to: LinkProps['to'];
    status: ShownStatus;
    roleTitle: string;
    /** Left out before the first turn, and once the task is over. */
    accountName?: string;
    /** The linked computer where it runs or runs next. Left out on this one. */
    machineId?: Id;
    /** What is wrong with that computer and what happens next. All of it is shown, however long. */
    notice?: Line | undefined;
    /** From `taskLine`. */
    lines: readonly Line[];
    /** Titles, in words that say which ones are done. */
    dependsOn?: readonly string[];
    /** Since when it has been in this state, where that is known. */
    since?: Ms | null;
    /** What the owner does about it, such as "Review changes". Given only where the task waits for them. */
    action?: string;
  }
}
