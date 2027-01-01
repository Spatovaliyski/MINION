import type { Id } from '@orc/contracts';
import classnames from 'classnames';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { Monitor, MonitorX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './MachineMark.scss';

/** On which computer something runs, in as little as a name. One that doesn't answer looks different, and a screen reader hears it. */
export function MachineMark({ machineId, className }: MachineMark.Props) {
  const { t } = useTranslation();
  const { machines } = useMachines();
  const nameOf = useMachineName();
  const name = machineId === null ? t('linked.this_computer') : nameOf(machineId);
  const isSilent = machines.some(({ id, state }) => id === machineId && state !== 'connected');
  const label = t(isSilent ? 'linked.task.on_silent' : 'linked.task.on', { name });
  const Icon = isSilent ? MonitorX : Monitor;

  return (
    <span className={classnames(cssClasses.mark, isSilent && cssClasses.silent, className)} title={label}>
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      <span className={cssClasses.spoken}>{label}</span>
      <span className={cssClasses.name} aria-hidden>
        {name}
      </span>
    </span>
  );
}

export namespace MachineMark {
  export interface Props {
    /** Null: this computer. */
    machineId: Id | null;
    className?: string;
  }
}
