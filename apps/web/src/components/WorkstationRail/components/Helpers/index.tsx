import type { MachineView, TaskView } from '@orc/contracts';
import { StatusMark } from 'components/StatusMark';
import { useOverview } from 'hooks/useLive';
import { useLiveMachines } from 'hooks/useMachines';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { helpersIn, slotsOf } from 'utils/machines';
import { formatGigabytes } from 'utils/quantity';
import cssClasses from './Helpers.scss';

/** More tasks on one computer are only counted, so that six computers stay easy to read. */
const TASKS_SHOWN = 2;

function Helper({ machine, tasks }: { machine: MachineView; tasks: readonly TaskView[] }) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const { name, state, running, load } = machine;
  const slots = slotsOf(machine);
  const isOnline = state === 'connected';
  // Every running task is one job. Whatever else runs there is a check, or a task whose agent hasn't started.
  const others = Math.max(0, running.there - tasks.length);
  const away = state === 'version_mismatch' ? 'linked.rail.version' : 'linked.rail.away';

  return (
    <li className={cssClasses.helper}>
      <div className={cssClasses.head}>
        <Monitor size={16} strokeWidth={1.75} aria-hidden />
        <span className={cssClasses.name} title={name}>
          {name}
        </span>
        <StatusMark tone={isOnline ? 'ok' : 'warn'} label={t(isOnline ? 'linked.list.online' : away)} isIconOnly={isOnline} />
      </div>
      {isOnline && <p className={cssClasses.note}>{slots ? t('linked.rail.slots', slots) : t('linked.rail.nothing')}</p>}
      {load && <p className={cssClasses.note}>{t('linked.rail.load', { cpu: Math.round(load.cpuPct), disk: formatGigabytes(load.diskFree), memory: formatGigabytes(load.ramFree) })}</p>}
      {tasks.length + others > 0 ? (
        <ul className={cssClasses.jobs}>
          {tasks.slice(0, TASKS_SHOWN).map(task => (
            <li key={task.id}>
              <Link to={linkTo(task.id)} title={task.title}>
                {task.title}
              </Link>
            </li>
          ))}
          {tasks.length > TASKS_SHOWN && <li>{t('linked.rail.more', { count: tasks.length - TASKS_SHOWN })}</li>}
          {others > 0 && <li>{t('linked.rail.checks', { count: others })}</li>}
        </ul>
      ) : (
        slots && <p className={cssClasses.note}>{t('linked.rail.idle')}</p>
      )}
    </li>
  );
}

/** The computers that help this one: their slots, and what each does right now, in all projects. Nothing without any. */
export function Helpers() {
  const { t } = useTranslation();
  const { machines } = useLiveMachines();
  const tasks = useOverview()?.tasks ?? [];
  const helpers = helpersIn(machines);
  if (helpers.length === 0) return null;

  return (
    <section className={cssClasses.section} aria-label={t('linked.rail.title')}>
      <h2 className={cssClasses.heading}>{t('linked.rail.title')}</h2>
      <ul className={cssClasses.list}>
        {helpers.map(machine => (
          <Helper key={machine.id} machine={machine} tasks={tasks.filter(({ machineId, state }) => machineId === machine.id && state === 'running')} />
        ))}
      </ul>
    </section>
  );
}
