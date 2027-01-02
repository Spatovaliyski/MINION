import { THIS_COMPUTER, type Id, type ProjectView } from '@orc/contracts';
import { Select } from 'components/ui/Select';
import { useMachineName } from 'hooks/useMachines';
import { useTranslation } from 'react-i18next';

/**
 * Which computer one task runs on: as its project, this one, or a helper by name. Nothing in a project that no linked computer
 * works for, because there is nothing to choose.
 */
export function PlaceSelect({ project, value, note, disabled = false, onChange }: PlaceSelect.Props) {
  const { t } = useTranslation();
  const nameOf = useMachineName();
  const { helpers = [], runsOn = 'auto' } = project;
  if (helpers.length === 0) return null;
  // The helpers are live: one that is gone counts as not chosen.
  const chosen = helpers.find(({ machineId }) => machineId === value)?.machineId ?? (value === THIS_COMPUTER ? value : null);
  const isHelper = chosen !== null && chosen !== THIS_COMPUTER;

  return (
    <Select
      label={t('linked.place.label')}
      hint={note ?? (isHelper ? t('linked.place.waits', { name: nameOf(chosen) }) : undefined)}
      options={[
        { value: '', label: t(`linked.place.project.${runsOn}`) },
        { value: THIS_COMPUTER, label: t('linked.this_computer') },
        ...helpers.map(({ machineId }) => ({ value: machineId, label: nameOf(machineId) })),
      ]}
      value={chosen ?? ''}
      disabled={disabled}
      onChange={event => onChange(event.target.value || null)}
    />
  );
}

export namespace PlaceSelect {
  export interface Props {
    project: Pick<ProjectView, 'helpers' | 'runsOn'>;
    /** Null: as the project. */
    value: Id | null;
    /** In place of the usual hint, such as why it can't change. */
    note?: string | undefined;
    disabled?: boolean;
    onChange: (value: Id | null) => void;
  }
}
