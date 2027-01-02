import classnames from 'classnames';
import { CircleCheck, CircleDashed, CircleDot, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ShownState, TodoProgress } from 'utils/todoProgress';
import cssClasses from './TodoList.scss';

/** `stopped` stands still: nobody is at that step. */
const MARKS: Record<ShownState, LucideIcon> = { done: CircleCheck, doing: LoaderCircle, open: CircleDashed, stopped: CircleDot };

/** An agent's own plan for its work, as steps that are done, going on and to come. */
export function TodoList({ progress: { steps, current }, isLive = false }: TodoList.Props) {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.wrapper}>
      <ol className={cssClasses.steps} aria-label={t('todo.title')}>
        {steps.map(({ text, state }, index) => {
          const Icon = MARKS[state];
          return (
            // Agents can write the same step twice.
            <li key={index} className={classnames(cssClasses.step, cssClasses[state])} aria-current={state === 'doing' ? 'step' : undefined}>
              <Icon className={classnames(cssClasses.mark, cssClasses[state])} size={16} strokeWidth={1.75} aria-hidden />
              <span>
                <span className={cssClasses.hidden}>{t(`todo.state.${state}`)} </span>
                {text}
              </span>
            </li>
          );
        })}
      </ol>
      {isLive && (
        // The only part that is read out by itself, so that a change is heard once.
        <p role="status" className={cssClasses.hidden}>
          {current && t('todo.now', { step: current.text })}
        </p>
      )}
    </div>
  );
}

export namespace TodoList {
  export interface Props {
    progress: TodoProgress;
    /** Says each new step to a screen reader. For one list on a page at most. */
    isLive?: boolean;
  }
}
