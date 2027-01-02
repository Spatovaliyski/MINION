import type { LentWork } from '@orc/contracts';
import { Elapsed } from 'components/Elapsed';
import { TaskState } from 'components/TaskState';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatTime } from 'utils/dateFormat';
import { lentLook, lentStateText, lentTitle } from 'utils/lentWork';
import { paths } from 'utils/paths';
import cssClasses from './WorkRow.scss';

/** One task or check of another computer, as a whole the link to what happens in it. */
export function WorkRow({ work }: WorkRow.Props) {
  const { t } = useTranslation();
  const { machineId, jobId, givenBy, project, role, account, startedAt, endedAt, checks } = work;
  const facts = [project, role, account?.alias, ...checks.map(({ name }) => name)].filter(Boolean);

  return (
    <li>
      <Link to={paths.workItem(machineId, jobId)} className={cssClasses.row}>
        <span className={cssClasses.about}>
          <span className={cssClasses.title}>{lentTitle(work, t)}</span>
          <span className={cssClasses.note}>{t('lentWork.given_by', { name: givenBy })}</span>
          <span className={cssClasses.note}>{facts.join(' · ')}</span>
        </span>
        <span className={cssClasses.state}>
          <TaskState {...lentLook(work)} label={lentStateText(work, t)} className={cssClasses.word} />
          <span className={cssClasses.note}>
            {endedAt === null ? (
              <>
                {t('lentWork.since', { time: formatTime(startedAt) })} · <Elapsed since={startedAt} label={t('lentWork.running_for')} inMinutes />
              </>
            ) : (
              t('lentWork.ended_at', { time: formatTime(endedAt) })
            )}
          </span>
        </span>
        <ChevronRight className={cssClasses.icon} size={16} strokeWidth={1.75} aria-hidden />
      </Link>
    </li>
  );
}

export namespace WorkRow {
  export interface Props {
    work: LentWork;
  }
}
