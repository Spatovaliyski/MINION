import { canChoosePlace, type ProjectView, type TaskView } from '@orc/contracts';
import { PlaceSelect } from 'components/PlaceSelect';
import { useMachineName } from 'hooks/useMachines';
import { useTaskActions } from 'hooks/useTaskActions';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isLeftBehind } from 'utils/machines';
import { paths } from 'utils/paths';
import cssClasses from './Place.scss';

/**
 * Where an open task runs, changeable until a computer has something of it. Where the choice of the project keeps it waiting, the way
 * to that choice, also when no linked computer is left to choose.
 */
export function Place({ task, project, disabled = false }: Place.Props) {
  const { t } = useTranslation();
  const nameOf = useMachineName();
  const { busy, setPlace } = useTaskActions();
  const owner = task.machineId ?? (isLeftBehind(task) ? task.makers?.[0] : undefined);
  const begun = owner === undefined ? t('linked.place.begun_here') : t('linked.place.begun', { name: nameOf(owner) });
  const canChoose = canChoosePlace(task);
  const isKeptByProject = task.runsOn === undefined && task.wait.some(({ code }) => code === 'machine_choice');

  return (
    <>
      <PlaceSelect
        project={project}
        value={task.runsOn ?? null}
        note={canChoose ? undefined : begun}
        disabled={!canChoose || busy || disabled}
        onChange={place => void setPlace(task.id, place)}
      />
      {isKeptByProject && (
        <Link className={cssClasses.link} to={`${paths.projectSettings(project.id)}#helpers`}>
          {t('linked.place.to_settings')}
        </Link>
      )}
    </>
  );
}

export namespace Place {
  export interface Props {
    task: TaskView;
    project: ProjectView;
    disabled?: boolean;
  }
}
