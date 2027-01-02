import type { MachineLoad } from '@orc/contracts';
import { Meter } from 'components/Meter';
import { useTranslation } from 'react-i18next';
import { formatGigabytes, usedShare } from 'utils/quantity';
import cssClasses from './Load.scss';

/** What a linked computer has, and how much of it is in use now. */
export function Load({ name, load }: Load.Props) {
  const { t } = useTranslation();
  const { processor, cores, cpuPct, ramFree, ramTotal, diskFree, diskTotal, workers } = load;
  const about = [processor, cores !== null && t('linked.load.cores', { count: cores })].filter(Boolean).join(', ');
  const freeOf = (free: number, total: number) => t('linked.load.free', { free: formatGigabytes(free), total: formatGigabytes(total) });

  return (
    <div className={cssClasses.load} role="group" aria-label={t('linked.load.title', { name })}>
      <div className={cssClasses.processor}>
        <Meter label={t('linked.load.processor')} pct={cpuPct} />
        {about !== '' && <span className={cssClasses.about}>{about}</span>}
      </div>
      <Meter label={t('linked.load.memory')} pct={usedShare(ramFree, ramTotal)} text={freeOf(ramFree, ramTotal)} />
      <Meter label={t('linked.load.disk')} pct={usedShare(diskFree, diskTotal)} text={freeOf(diskFree, diskTotal)} />
      <Meter label={t('linked.load.workers')} pct={usedShare(workers.total - workers.inUse, workers.total)} text={t('linked.load.slots', workers)} />
    </div>
  );
}

export namespace Load {
  export interface Props {
    /** Of the computer. */
    name: string;
    load: MachineLoad;
  }
}
