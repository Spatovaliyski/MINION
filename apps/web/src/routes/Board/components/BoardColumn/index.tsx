import type { TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { TaskState } from 'components/TaskState';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { Column } from '../../board';
import cssClasses from './BoardColumn.scss';

/** Finished work is looked up rarely, and would otherwise be most of a phone's list. */
const DONE_SHOWN = 10;

/** One group of tasks: a lane on a wide screen, a part of the list on a phone. */
export function BoardColumn({ column, tasks, cancelled = [], note, renderTask }: BoardColumn.Props) {
  const { t } = useTranslation();
  const [showsAll, setShowsAll] = React.useState(false);
  const [showsCancelled, setShowsCancelled] = React.useState(false);
  const titleId = React.useId();
  const title = t(`board.column.${column}`);
  const canFold = column === 'done' && tasks.length > DONE_SHOWN;
  const shown = canFold && !showsAll ? tasks.slice(0, DONE_SHOWN) : tasks;

  return (
    <section className={classnames(cssClasses.column, tasks.length === 0 && cancelled.length === 0 && cssClasses.empty)} aria-labelledby={titleId}>
      <h2 id={titleId} className={cssClasses.title} aria-label={t('board.column_count', { title, number: tasks.length })}>
        {/* The lane's name stands beside it, so the icon's own word would say it twice. */}
        <span className={cssClasses.icon} aria-hidden>
          <TaskState status={column} isIconOnly isStill />
        </span>
        <span className={cssClasses.name}>{title}</span>
        <span className={cssClasses.count}>{tasks.length}</span>
      </h2>
      <div className={cssClasses.scroll}>
        {note && tasks.length === 0 && <p className={cssClasses.note}>{note}</p>}
        <ul className={cssClasses.list}>
          {shown.map(task => (
            <li key={task.id}>{renderTask(task)}</li>
          ))}
        </ul>
        {canFold && (
          <Button kind="ghost" size="sm" aria-expanded={showsAll} onClick={() => setShowsAll(current => !current)}>
            {t(showsAll ? 'board.show_less' : 'board.show_all', { number: tasks.length })}
          </Button>
        )}
        {cancelled.length > 0 && (
          <Button kind="ghost" size="sm" aria-expanded={showsCancelled} onClick={() => setShowsCancelled(current => !current)}>
            {t(showsCancelled ? 'board.hide_cancelled' : 'board.show_cancelled', { number: cancelled.length })}
          </Button>
        )}
        {showsCancelled && (
          <ul className={cssClasses.list}>
            {cancelled.map(task => (
              <li key={task.id}>{renderTask(task)}</li>
            ))}
          </ul>
        )}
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
    /** What the lane is for, said while nothing is in it. */
    note?: string;
    renderTask: (task: TaskView) => React.ReactNode;
  }
}
