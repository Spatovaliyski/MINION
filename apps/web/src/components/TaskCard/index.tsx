import { MAX_CORRECTIVE_PASSES, type Id, type Ms, type ProviderId, type TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { Elapsed } from 'components/Elapsed';
import { MachineMark } from 'components/MachineMark';
import { ProviderTile } from 'components/ProviderTile';
import { TaskState } from 'components/TaskState';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Menu } from 'components/ui/Menu';
import { GitBranch } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, type LinkProps } from 'react-router';
import { stateLabel } from 'utils/fixing';
import { shortBranch } from 'utils/folderName';
import { lineText, type Line } from 'utils/taskLine';
import type { ShownStatus } from 'utils/taskStatus';
import cssClasses from './TaskCard.scss';

/**
 * A task in one glance: what it is and whose, what there is of it, and at the foot how it stands. The whole
 * card opens it, but only its title is announced as the link. Its menu also opens by a right click.
 */
export function TaskCard({ task, to, status, statusLine, provider, roleTitle, accountName, machineId, notice, lines, dependsOn = [], since = null, checks = null, action, menu = [] }: TaskCard.Props) {
  const { t } = useTranslation();
  const card = React.useRef<HTMLElement>(null);
  const texts = lines.map(line => lineText(line, t));
  // Only until it is handed in again. Where it stopped for good, the line above says so.
  const isBack = task.lastError !== null && (task.state === 'ready' || task.state === 'running');
  const size = task.facts && task.facts.fileCount > 0 ? task.facts : null;
  const isYours = status === 'needs_you';

  return (
    <article ref={card} className={classnames(cssClasses.card, isYours && cssClasses.attention)}>
      <div className={cssClasses.main}>
        <div className={cssClasses.head}>
          {provider && <ProviderTile provider={provider} size="sm" />}
          <h3 className={cssClasses.heading}>
            {/* Dragging the card must not drag the address. */}
            <Link to={to} className={cssClasses.title} draggable={false}>
              {task.title}
            </Link>
          </h3>
          {menu.length > 0 && (
            <div className={cssClasses.menu}>
              <Menu label={t('board.card.menu', { title: task.title })} items={menu} contextRef={card} />
            </div>
          )}
        </div>
        <div className={cssClasses.who}>
          <span className={cssClasses.names}>{accountName ? `${roleTitle}, ${accountName}` : roleTitle}</span>
          {task.kind === 'report' && <Badge>{t('task.report')}</Badge>}
          {machineId !== undefined && <MachineMark machineId={machineId} className={cssClasses.machine} />}
        </div>
        {(size || checks) && (
          <div className={cssClasses.work}>
            {task.branch && size && (
              <span className={cssClasses.branch} title={task.branch}>
                <GitBranch size={12} strokeWidth={1.75} aria-hidden />
                <span>{shortBranch(task.branch)}</span>
              </span>
            )}
            {size && (
              <span className={cssClasses.size}>
                <span className={cssClasses.hidden}>{t('facts.size', { count: size.fileCount, added: size.added, removed: size.removed })}</span>
                <span className={cssClasses.added} aria-hidden>{`+${size.added}`}</span>
                <span className={cssClasses.removed} aria-hidden>{`−${size.removed}`}</span>
              </span>
            )}
            {checks && <TaskState className={cssClasses.checks} status={checks === 'passed' ? 'done' : 'failed'} label={t(`task.checks.${checks}`)} />}
          </div>
        )}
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
      </div>
      <div className={cssClasses.foot}>
        <TaskState status={status} label={statusLine ? lineText(statusLine, t) : stateLabel(task, status, t)} className={cssClasses.status} />
        {since !== null && (
          <span className={cssClasses.since}>
            <Elapsed since={since} label={t(status === 'working' ? 'board.working_for' : 'board.for')} inMinutes />
          </span>
        )}
        {action && (
          <Button kind={isYours ? 'decision' : 'secondary'} size="sm" className={cssClasses.action} disabled={action.busy} onClick={action.onPress}>
            {action.label}
          </Button>
        )}
      </div>
    </article>
  );
}

export namespace TaskCard {
  export interface Props {
    task: Pick<TaskView, 'kind' | 'title' | 'state' | 'correctivePasses' | 'lastError' | 'headSha' | 'conflict' | 'branch' | 'facts'>;
    to: LinkProps['to'];
    status: ShownStatus;
    /** In place of the state's word, where a line says it and more, such as how long ago it was merged. */
    statusLine?: Line | undefined;
    /** Whose agent does it or is to do it. Left out where that isn't known. */
    provider?: ProviderId | undefined;
    roleTitle: string;
    /** Left out before the first turn, and once the task is over. */
    accountName?: string | undefined;
    /** The linked computer where it runs or runs next. Left out on this one. */
    machineId?: Id | undefined;
    /** What is wrong with that computer and what happens next. All of it is shown, however long. */
    notice?: Line | undefined;
    /** From `taskLine`. */
    lines: readonly Line[];
    /** The titles of those that are not done yet. */
    dependsOn?: readonly string[];
    /** Since when it has been in this state, where that is known. */
    since?: Ms | null;
    /** How the checks of its newest work ended. Left out while they run or before there are any. */
    checks?: 'passed' | 'failed' | null;
    /** What the owner does next about it, such as "Review changes". Given only where that is the one thing to do. */
    action?: { label: string; busy?: boolean; onPress: () => void } | undefined;
    /** What else can be done with it right here. */
    menu?: readonly Menu.Item[];
  }
}
