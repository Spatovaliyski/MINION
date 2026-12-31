import type { AccountView, AgentAddress, SessionView, TaskView } from '@orc/contracts';
import { ApprovalMenu } from 'components/ApprovalMenu';
import { Button } from 'components/ui/Button';
import { useContinuation } from 'hooks/useContinuation';
import { useFilledTask } from 'hooks/useFilledTask';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { SessionsService } from 'services/Sessions';
import type { ProjectData } from 'utils/liveViews';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { leadNaming, roleNameOf } from 'utils/roleChats';
import { shortSha } from 'utils/shortSha';
import { isOver, taskStatus } from 'utils/taskStatus';
import { Composer } from '../Composer';
import cssClasses from './PastDock.scss';

/** The limit of the form. */
const TITLE_MAX = 200;

/** What the daemon looks at to say whether a chat can go on, as far as this page hears of it. */
const versionOf = (data: ProjectData, accounts: readonly AccountView[], role: string, open: SessionView | undefined) => {
  const { active, bindings } = [...data.roles, ...(data.direct ? [data.direct] : [])].find(({ name }) => name === role) ?? {};
  return JSON.stringify([open?.id, open?.runningTurn?.id, active, bindings, accounts.map(({ id, status, enabled }) => [id, status, enabled])]);
};

/** The session of a task can't go on without its branch and folder, so the way on is another task. */
function OverTask({ data, task }: { data: ProjectData; task: TaskView }) {
  const { t } = useTranslation();
  const openTask = useFilledTask(data.project.id);
  const { id, title, mergeSha } = task;
  const status = t(`task.status.${taskStatus(task)}`);
  return (
    <div className={cssClasses.ended}>
      <span>{t('composer.past.task_over', { status })}</span>
      <Button
        onClick={() =>
          openTask({
            title: t('composer.past.follow_up_title', { title }).slice(0, TITLE_MAX),
            brief: t(mergeSha === null ? 'composer.past.follow_up_brief' : 'composer.past.follow_up_brief_merged', { id, title, sha: mergeSha && shortSha(mergeSha) }),
            acceptance: '',
            role: task.role,
          })
        }
      >
        {t('composer.past.follow_up')}
      </Button>
    </div>
  );
}

/** A chat that is over: the message box when it can go on, and otherwise why not. */
function PastChat({ data, accounts, session, to }: { data: ProjectData; accounts: readonly AccountView[]; session: SessionView; to: AgentAddress }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id: projectId } = data.project;
  const { role } = session;
  const open = data.sessions.find(row => row.role === role && row.taskId === null && row.endedAt === null);
  const { continuation, refetch } = useContinuation(projectId, session.id, versionOf(data, accounts, role, open));
  /** The owner chose to start over from the summary. */
  const [isSummary, setIsSummary] = React.useState(false);
  if (continuation === null) return <p className={cssClasses.ended}>{t('composer.ended')}</p>;

  const { problem, canSummarize, isBusy } = continuation;
  const as: SessionsService.GoOn['as'] | null = problem === null ? 'same' : isSummary && canSummarize ? 'summary' : null;
  const name = roleNameOf(data.roles, role, t);
  if (as === null) {
    const account = accounts.find(row => row.id === session.accountId)?.alias ?? t('composer.past.its_account');
    return (
      <div className={cssClasses.ended} role="status">
        <span>{t(`composer.past.problem.${problem}`, { name, account })}</span>
        {canSummarize && <Button onClick={() => setIsSummary(true)}>{t('composer.past.start_summary')}</Button>}
      </div>
    );
  }
  const does = t(`composer.past.${as}`);
  return (
    <Composer
      key={as}
      projectId={projectId}
      to={to}
      naming={leadNaming(data.roles, t)}
      approvals={<ApprovalMenu project={data.project} isFolding />}
      runningSessionId={null}
      isWaiting={false}
      goOn={{ sessionId: session.id, as }}
      note={isBusy ? t('composer.past.busy', { name }) : open ? `${does} ${t('composer.past.moves', { title: open.title })}` : does}
      isBlocked={isBusy}
      taskState={null}
      // Refused: something changed that this page has not heard of.
      onSent={isSent => (isSent ? void navigate(paths.role(projectId, role), { replace: true, state: FOCUS_COMPOSER }) : refetch())}
    />
  );
}

/** Stands in the place of the message box below a session that has ended. */
export function PastDock({ data, accounts, session, task, to }: PastDock.Props) {
  const { t } = useTranslation();
  // Whose an archived session was is unknown until it was looked up, and a task can be gone.
  if (!session || (session.taskId !== null && !task)) return <p className={cssClasses.ended}>{t('composer.ended')}</p>;
  if (!task) return <PastChat data={data} accounts={accounts} session={session} to={to} />;
  if (isOver(task)) return <OverTask data={data} task={task} />;
  return (
    <Composer
      projectId={data.project.id}
      to={to}
      naming={leadNaming(data.roles, t)}
      approvals={<ApprovalMenu project={data.project} isFolding />}
      runningSessionId={null}
      isWaiting={false}
      note={t('composer.past.task_open')}
      taskState={task.state}
    />
  );
}

export namespace PastDock {
  export interface Props {
    data: ProjectData;
    accounts: readonly AccountView[];
    /** Undefined for an archived one until it was looked up. */
    session: SessionView | undefined;
    /** Undefined for a chat. */
    task: TaskView | undefined;
    to: AgentAddress;
  }
}
