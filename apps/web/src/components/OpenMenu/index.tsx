import type { Id, ProjectView } from '@orc/contracts';
import classnames from 'classnames';
import { Menu } from 'components/ui/Menu';
import { ChevronDown, SquareArrowOutUpRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './OpenMenu.scss';
import { useOpenItems } from './useOpenItems';

/** Ways to a project, or to the folder of one of its tasks, in the programs of the PC. Nothing on any other device. */
export function OpenMenu({ project, taskId, className }: OpenMenu.Props) {
  const { t } = useTranslation();
  const { items, refresh } = useOpenItems(project, taskId);
  if (items.length === 0) return null;
  const label = t(taskId === undefined ? 'open.title' : 'open.task_title');

  return (
    <Menu
      label={label}
      buttonClassName={classnames(cssClasses.trigger, taskId === undefined && cssClasses.folding, className)}
      trigger={
        <>
          <SquareArrowOutUpRight size={14} strokeWidth={1.75} aria-hidden />
          <span className={cssClasses.name}>{label}</span>
          <ChevronDown className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />
        </>
      }
      note={taskId === undefined ? undefined : t('open.task_note')}
      onOpen={refresh}
      items={items}
    />
  );
}

export namespace OpenMenu {
  export interface Props {
    project: Pick<ProjectView, 'id' | 'mode'>;
    /** Its own folder instead of the project's. Only while it has one. */
    taskId?: Id;
    /** For its place in what is around it. */
    className?: string;
  }
}
