import classnames from 'classnames';
import { useTranslation } from 'react-i18next';
import type { ShownStatus } from 'utils/taskStatus';
import { TASK_STATES } from './states';
import cssClasses from './TaskState.scss';

/** A state as an icon, a word and its colour, the same everywhere. Never the colour alone. */
export function TaskState({ status, label, isIconOnly = false, isStill = false, className }: TaskState.Props) {
  const { t } = useTranslation();
  const { icon: Icon, tone, spins } = TASK_STATES[status];
  const word = label ?? t(`task.status.${status}`);

  return (
    <span className={classnames(cssClasses.state, cssClasses[tone], isIconOnly && cssClasses.iconOnly, className)} title={isIconOnly ? word : undefined}>
      <Icon className={classnames(cssClasses.icon, spins && !isStill && cssClasses.spin)} size={14} strokeWidth={2} aria-hidden />
      {/* Where only the icon shows, a screen reader still gets the word. */}
      <span className={isIconOnly ? cssClasses.hidden : undefined}>{word}</span>
    </span>
  );
}

export namespace TaskState {
  export interface Props {
    status: ShownStatus;
    /** Says it more closely than the state's word, such as for how many workers somebody waits. */
    label?: string;
    isIconOnly?: boolean;
    /** For a key or a title, which names a state nobody may be in. Turning would read as work going on. */
    isStill?: boolean;
    className?: string;
  }
}
