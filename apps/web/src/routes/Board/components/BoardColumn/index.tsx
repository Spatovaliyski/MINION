import type { TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { TASK_STATES } from 'components/TaskState/states';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { Column } from '../../board';
import cssClasses from './BoardColumn.scss';

/** Finished work is looked up rarely, and would otherwise be most of a phone's list. */
const DONE_SHOWN = 10;
const APART = ['cancelled', 'cleared'] as const;

/** One group of tasks: a lane on a wide screen, a part of the list on a phone. */
export function BoardColumn({ column, tasks, cancelled = [], cleared = [], note, action, renderTask, cardProps, dropProps }: BoardColumn.Props) {
  const { t } = useTranslation();
  const [showsAll, setShowsAll] = React.useState(false);
  const [shownApart, setShownApart] = React.useState<(typeof APART)[number] | null>(null);
  const titleId = React.useId();
  const title = t(`board.column.${column}`);
  const canFold = column === 'done' && tasks.length > DONE_SHOWN;
  const shown = canFold && !showsAll ? tasks.slice(0, DONE_SHOWN) : tasks;
  const apart = { cancelled, cleared };
  const isEmpty = tasks.length === 0 && cancelled.length === 0 && cleared.length === 0 && !dropProps;

  const listOf = (rows: readonly TaskView[]) => (
    <ul className={cssClasses.list}>
      {rows.map(task => (
        <li key={task.id} data-task={task.id} {...cardProps?.(task, column)}>
          {renderTask(task)}
        </li>
      ))}
    </ul>
  );

  return (
    <section className={classnames(cssClasses.column, isEmpty && cssClasses.empty, dropProps && cssClasses.target)} aria-labelledby={titleId} data-column={column} {...dropProps}>
      <div className={cssClasses.head}>
        <h2 id={titleId} className={cssClasses.title} aria-label={t('board.column_count', { title, number: tasks.length })}>
          <span className={classnames(cssClasses.dot, cssClasses[TASK_STATES[column].tone])} aria-hidden />
          <span className={cssClasses.name}>{title}</span>
          <span className={cssClasses.count}>{tasks.length}</span>
        </h2>
        {action}
      </div>
      <div className={cssClasses.scroll}>
        {dropProps && <p className={cssClasses.drop}>{t('board.drop')}</p>}
        {note && tasks.length === 0 && <p className={cssClasses.note}>{note}</p>}
        {listOf(shown)}
        {canFold && (
          <Button kind="ghost" size="sm" aria-expanded={showsAll} onClick={() => setShowsAll(current => !current)}>
            {t(showsAll ? 'board.show_less' : 'board.show_all', { number: tasks.length })}
          </Button>
        )}
        {APART.filter(kind => apart[kind].length > 0).map(kind => {
          const isShown = shownApart === kind;
          return (
            <React.Fragment key={kind}>
              <Button kind="ghost" size="sm" aria-expanded={isShown} onClick={() => setShownApart(isShown ? null : kind)}>
                {t(`board.${isShown ? 'hide' : 'show'}_${kind}`, { number: apart[kind].length })}
              </Button>
              {isShown && listOf(apart[kind])}
            </React.Fragment>
          );
        })}
      </div>
    </section>
  );
}

export namespace BoardColumn {
  export interface Props {
    column: Column;
    tasks: readonly TaskView[];
    /** Behind a button below the finished ones. */
    cancelled?: readonly TaskView[];
    /** The same for those that were taken off the board. */
    cleared?: readonly TaskView[];
    /** What the lane is for, said while nothing is in it. */
    note?: string | undefined;
    /** At the end of its title. */
    action?: React.ReactNode;
    renderTask: (task: TaskView) => React.ReactNode;
    /** From `useCardDrag`, as `dropProps`. */
    cardProps?: ((task: TaskView, column: Column) => React.ComponentProps<'li'> | null) | undefined;
    /** Given while a card can be dropped here. */
    dropProps?: Pick<React.ComponentProps<'section'>, 'onDragOver' | 'onDrop'> | undefined;
  }
}
