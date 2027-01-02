import type { LentWork } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { TaskState } from 'components/TaskState';
import { TodoList } from 'components/TodoList';
import { Spinner } from 'components/ui/Spinner';
import { AppFrame } from 'layouts/AppFrame';
import { ArrowLeft, CircleX, Eye, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { Transcript } from 'routes/Project/components/Transcript';
import { formatTime } from 'utils/dateFormat';
import { GATE_LOOKS, lentLook, lentStateText, lentTitle } from 'utils/lentWork';
import { paths } from 'utils/paths';
import { todoLine, todoProgress } from 'utils/todoProgress';
import { useLentPage, type ShownPage } from '../../hooks/useLentPage';
import cssClasses from './WorkPage.scss';

const NONE = [] as const;
const doNothing = () => {};

/** The names of its checks and how each went. What they print goes only to the main. */
function Checks({ checks }: Pick<LentWork, 'checks'>) {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.checks}>
      <Group title={t('lentWork.page.checks')}>
        {checks.map(({ name, status }) => (
          <Row key={name} label={name}>
            <TaskState status={status === null ? 'waiting' : GATE_LOOKS[status]} isMoving={status === 'running'} label={t(status === null ? 'lentWork.page.check_waiting' : `taskPanel.checks.status.${status}`)} />
          </Row>
        ))}
        {checks.length === 0 && <Row label={t('lentWork.page.checks_none')} />}
      </Group>
    </div>
  );
}

function Agent({ page: { work, turn, items } }: { page: ShownPage }) {
  const { t } = useTranslation();
  const running = turn?.kind === 'turn' && turn.state === 'running' ? { id: turn.turnId, startedAt: turn.at } : null;
  return (
    <Transcript
      sessionId={null}
      timeline={{ items, loading: false, error: null, hasOlder: false, loadingOlder: false, loadOlder: doNothing }}
      queued={NONE}
      runningTurnId={running?.id ?? null}
      // While it waits for an answer, nothing goes on. The line below says so.
      now={work.state === 'waiting' ? null : running}
      author={{ name: work.role ?? t('lentWork.page.agent'), provider: work.account?.provider }}
      tasks={NONE}
      roles={NONE}
      sessions={NONE}
      accounts={NONE}
      isLive={work.state !== 'ended'}
      emptyText={t('lentWork.page.empty')}
    />
  );
}

function Shown({ page }: { page: ShownPage }) {
  const { t } = useTranslation();
  const { work, turn, todo, isCut } = page;
  const isCheck = work.kind === 'check';
  const isRunning = turn?.kind === 'turn' && turn.state === 'running';
  const progress = todo && todoProgress({ taskId: work.jobId, endedAt: null, todo, runningTurn: isRunning ? { id: turn.turnId, startedAt: turn.at } : null });

  return (
    <div className={cssClasses.page}>
      <div className={cssClasses.top}>
        <p className={cssClasses.notice}>
          <Eye size={16} strokeWidth={1.75} aria-hidden />
          <span>{t(isCheck ? 'lentWork.page.notice_check' : 'lentWork.page.notice', { name: work.givenBy })}</span>
        </p>
        <p className={cssClasses.facts}>{[work.project, work.role, work.account?.alias, t('lentWork.since', { time: formatTime(work.startedAt) })].filter(Boolean).join(' · ')}</p>
        <Link to={paths.work} className={cssClasses.back}>
          <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
          {t('lentWork.page.all')}
        </Link>
        {isCut && (
          <p className={cssClasses.cut}>
            <History size={14} strokeWidth={1.75} aria-hidden />
            {t('lentWork.page.cut')}
          </p>
        )}
      </div>
      {isCheck ? <Checks checks={work.checks} /> : <Agent page={page} />}
      <div className={cssClasses.bottom}>
        {progress && (
          <details className={cssClasses.todo}>
            <summary>{todoLine(progress, t)}</summary>
            <TodoList progress={progress} />
          </details>
        )}
        <div className={cssClasses.state} role="status">
          <TaskState {...lentLook(work)} label={lentStateText(work, t)} />
          {work.waitsFor !== null && <p className={cssClasses.asked}>{t('lentWork.page.asks', { name: work.givenBy, title: work.waitsFor })}</p>}
        </div>
      </div>
    </div>
  );
}

function Work({ machineId, jobId }: { machineId: string; jobId: string }) {
  const { t } = useTranslation();
  const { page, isGone, error, reload } = useLentPage(machineId, jobId);

  if (isGone || (error && !page)) {
    return (
      <AppFrame title={t('lentWork.title')} place={t('lentWork.nav')} isStream isTitleShown>
        <div className={cssClasses.page}>
          <EmptyPlaceholder
            icon={isGone ? History : CircleX}
            isProblem={!isGone}
            message={t(isGone ? 'lentWork.page.gone' : 'lentWork.page.failed')}
            cta={isGone ? undefined : { message: t('connection.try_again'), action: reload }}
          />
          <Link to={paths.work} className={cssClasses.away}>
            {t('lentWork.page.all')}
          </Link>
        </div>
      </AppFrame>
    );
  }
  return (
    <AppFrame title={page ? lentTitle(page.work, t) : t('lentWork.title')} place={t('lentWork.nav')} isStream isTitleShown>
      {page ? (
        <Shown page={page} />
      ) : (
        <div className={cssClasses.loading}>
          <Spinner label={t('common.loading')} />
        </div>
      )}
    </AppFrame>
  );
}

/** What an agent or a check does here for another computer, live and to look at only: nothing on this page writes, answers or stops. */
export function WorkPage() {
  const { machineId = '', jobId = '' } = useParams();
  return <Work key={`${machineId}/${jobId}`} machineId={machineId} jobId={jobId} />;
}
