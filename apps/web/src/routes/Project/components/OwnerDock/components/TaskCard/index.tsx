import type { TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { Card } from 'components/ui/Card';
import { useNow } from 'hooks/useNow';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { CircleAlert } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AttentionKind } from 'utils/attention';
import type { TaskNeed } from 'utils/dockItems';
import type { ProjectData } from 'utils/liveViews';
import { titleOf } from 'utils/roleChats';
import { lineText, taskLine } from 'utils/taskLine';
import cssClasses from './TaskCard.scss';

/** An end in the reason is told in minutes. */
const TICK_MS = 30_000;

/** The words that "Needs you" has for the same thing. */
const KINDS: Record<TaskNeed['kind'], AttentionKind> = { failed: 'task', stuck: 'stuck', left: 'left', close: 'close', declined: 'declined', blocked: 'merge' };

/** A task that stands still until the owner looks at it. What to do about it needs the whole task, so this only leads there. */
export function TaskCard({ task, need, data, tools, className }: TaskCard.Props) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const now = useNow(TICK_MS);
  const reason = taskLine(task, need, data, null, now)
    .map(line => lineText(line, t))
    .join('. ');

  return (
    <Card className={classnames(cssClasses.card, className)} role="group" aria-label={task.title} tabIndex={-1}>
      <div className={cssClasses.header}>
        <CircleAlert size={14} strokeWidth={1.75} aria-hidden />
        <span className={cssClasses.kind}>{t(`needs.kind.${KINDS[need.kind]}`)}</span>
        <span className={cssClasses.role}>{titleOf(data.roles, task.role)}</span>
        <div className={cssClasses.tools}>{tools}</div>
      </div>
      <div className={cssClasses.main}>
        <div className={cssClasses.text}>
          <div className={cssClasses.title} title={task.title}>
            {task.title}
          </div>
          <p className={cssClasses.reason} title={reason}>
            {reason}
          </p>
        </div>
        <Link className={cssClasses.open} to={linkTo(task.id)} aria-label={t('needs.open_task_named', { title: task.title })}>
          {t('needs.open_task')}
        </Link>
      </div>
    </Card>
  );
}

export namespace TaskCard {
  export interface Props {
    task: TaskView;
    need: TaskNeed;
    /** Of its project. */
    data: ProjectData;
    /** Buttons at the top right that move or close the card. */
    tools: React.ReactNode;
    className?: string | undefined;
  }
}
