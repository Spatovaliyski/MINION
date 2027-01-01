import { CONFIG_FILE, type GateRunView, type GateStatus } from '@orc/contracts';
import { Elapsed } from 'components/Elapsed';
import { TaskState } from 'components/TaskState';
import { Button } from 'components/ui/Button';
import { useGateLog } from 'hooks/useGateLog';
import { useMachineName } from 'hooks/useMachines';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from 'utils/dateFormat';
import { formatElapsed } from 'utils/quantity';
import { shortSha } from 'utils/shortSha';
import type { ShownStatus } from 'utils/taskStatus';
import cssClasses from './Checks.scss';

/** As the states of a task look: a check is MINION's move, and then it is finished, broken or neither. */
const LOOKS: Record<GateStatus, ShownStatus> = { running: 'checking', passed: 'done', failed: 'failed', timeout: 'failed', aborted: 'closed' };

function Log({ run }: { run: GateRunView }) {
  const { t } = useTranslation();
  const { log, error } = useGateLog(run.id, run.status === 'running');
  if (error && !log) return <p className={cssClasses.note}>{t('taskPanel.checks.log_failed')}</p>;
  if (!log) return <p className={cssClasses.note}>{t('taskPanel.checks.log_loading')}</p>;
  if (log.lines.length === 0) return <p className={cssClasses.note}>{t('taskPanel.checks.log_empty')}</p>;
  return (
    <>
      {log.truncated && <p className={cssClasses.note}>{t('taskPanel.checks.log_cut', { number: log.lines.length })}</p>}
      <pre className={cssClasses.log} role="region" aria-label={t('taskPanel.checks.log', { name: run.gate })} tabIndex={0}>
        {log.lines.join('\n')}
      </pre>
    </>
  );
}

function Run({ run }: { run: GateRunView }) {
  const { t } = useTranslation();
  const nameOf = useMachineName();
  // A failed check is opened to see why, and that is nearly always the reason to look here.
  const [isOpen, setIsOpen] = React.useState(run.status === 'failed' || run.status === 'timeout');
  const facts = [
    t(`taskPanel.checks.phase.${run.phase}`),
    t('taskPanel.commit', { sha: shortSha(run.sha) }),
    run.exitCode !== null && t('taskPanel.checks.exit', { code: run.exitCode }),
    run.endedAt !== null && t('taskPanel.checks.took', { time: formatElapsed(run.endedAt - run.startedAt) }),
    formatDateTime(run.startedAt),
    run.machineId !== undefined && t('linked.task.check_on', { name: nameOf(run.machineId) }),
  ].filter(Boolean);

  return (
    <li className={cssClasses.run}>
      <div className={cssClasses.header}>
        <span className={cssClasses.name}>{run.gate}</span>
        <TaskState status={LOOKS[run.status]} label={t(`taskPanel.checks.status.${run.status}`)} />
        {run.endedAt === null && <Elapsed since={run.startedAt} label={t('taskPanel.checks.running_for')} />}
      </div>
      <p className={cssClasses.note}>{facts.join(' · ')}</p>
      <Button size="sm" className={cssClasses.toggle} aria-expanded={isOpen} onClick={() => setIsOpen(open => !open)}>
        {t(isOpen ? 'taskPanel.checks.hide_log' : 'taskPanel.checks.show_log')}
      </Button>
      {isOpen && <Log run={run} />}
    </li>
  );
}

/** What the checks said about the work, newest first, with their output. */
export function Checks({ runs, currentShas, hasGates }: Checks.Props) {
  const { t } = useTranslation();
  if (runs.length === 0) {
    return <p className={cssClasses.empty}>{hasGates ? t('taskPanel.checks.none') : t('taskPanel.checks.no_gates', { file: CONFIG_FILE })}</p>;
  }

  const sorted = [...runs].sort((a, b) => b.startedAt - a.startedAt);
  const groups = [
    { title: t('taskPanel.checks.current'), rows: sorted.filter(run => currentShas.includes(run.sha)) },
    { title: t('taskPanel.checks.earlier'), rows: sorted.filter(run => !currentShas.includes(run.sha)) },
  ].filter(group => group.rows.length > 0);

  return groups.map(group => (
    <section key={group.title} className={cssClasses.group}>
      <h3 className={cssClasses.title}>{group.title}</h3>
      <ul className={cssClasses.list}>
        {group.rows.map(run => (
          <Run key={run.id} run={run} />
        ))}
      </ul>
    </section>
  ));
}

export namespace Checks {
  export interface Props {
    runs: readonly GateRunView[];
    /** The task's commit and its merge commit. A pass on anything else proves nothing any more. */
    currentShas: readonly (string | null)[];
    hasGates: boolean;
  }
}
