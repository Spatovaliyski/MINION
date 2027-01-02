import classnames from 'classnames';
import { TASK_STATES } from 'components/TaskState/states';
import { useTranslation } from 'react-i18next';
import type { ShownStatus } from 'utils/taskStatus';
import cssClasses from './TaskProgress.scss';

/**
 * The order of the blocks, finished first. Closed and cancelled tasks are not listed: they count
 * neither as done nor as open, as in the project's own progress.
 */
const ORDER: readonly ShownStatus[] = ['done', 'working', 'checking', 'review', 'merging', 'needs_you', 'failed', 'waiting'];

/** What the short words name beside the finished ones, the most important first. The rest is in the full words. */
const NAMED = ['needs_you', 'failed', 'checking', 'merging', 'review', 'working'] as const satisfies readonly ShownStatus[];

/** Past this the blocks are too thin to tell apart, so the words say it alone. */
const MAX_BLOCKS = 24;

/**
 * How far the tasks are: one block for each, in the colour of its state, and how many are done.
 * Never a percentage. Nothing where no task counts.
 */
export function TaskProgress({ statuses, isAway = false, variant = 'inline', title, className }: TaskProgress.Props) {
  const { t } = useTranslation();
  const counted = statuses.filter(status => ORDER.includes(status)).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  if (counted.length === 0) return null;
  const numberOf = (status: ShownStatus) => counted.filter(other => other === status).length;
  const named = isAway ? undefined : NAMED.find(status => numberOf(status) > 0);
  const parts = ORDER.filter(status => numberOf(status) > 0).map(status => t(`task.progress_parts.${status}`, { number: numberOf(status) }));
  const legend = t(isAway ? 'task.progress_parts.label_away' : 'task.progress_parts.label', { parts: parts.join(', ') });
  const words = (
    <span className={cssClasses.words}>
      {t('task.progress', { done: numberOf('done'), total: counted.length })}
      {named && (
        <span className={cssClasses.more} aria-hidden>
          , {t(`task.progress_more.${named}`, { number: numberOf(named) })}
        </span>
      )}
      <span className={cssClasses.legend}>. {legend}</span>
    </span>
  );
  // The words say it, so the blocks are only for the eye.
  const bar = counted.length <= MAX_BLOCKS && (
    <span className={cssClasses.bar} aria-hidden>
      {counted.map((status, index) => (
        <span key={index} className={classnames(cssClasses.block, cssClasses[TASK_STATES[status].tone])} />
      ))}
    </span>
  );

  return (
    <div className={classnames(cssClasses.progress, cssClasses[variant], className)} title={legend}>
      {variant === 'wide' ? (
        <>
          <div className={cssClasses.head}>
            {title && <span className={cssClasses.title}>{title}</span>}
            {words}
          </div>
          {bar}
        </>
      ) : (
        <>
          {bar}
          {words}
        </>
      )}
    </div>
  );
}

export namespace TaskProgress {
  export interface Props {
    /** One for each task, in any order. */
    statuses: readonly ShownStatus[];
    /** The PC can't be reached, so nobody knows what still goes on. */
    isAway?: boolean;
    /** `inline` is a short bar with the words beside it, `wide` a bar across with the words above. */
    variant?: 'inline' | 'wide';
    /** What the tasks are for, above a wide bar. */
    title?: string;
    className?: string;
  }
}
