import { isTaskDone, LEAD_ROLE, type Id, type Ms, type PushView, type TaskView } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { PushLine } from 'components/PushLine';
import { TaskCard } from 'components/TaskCard';
import { Button } from 'components/ui/Button';
import { useOverview, useProject } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import { usePush } from 'hooks/usePush';
import { useLiveSystem } from 'hooks/useSystem';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { AppFrame } from 'layouts/AppFrame';
import { CircleX, Plus, SquareKanban } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useParams } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import { allSlots, decidesHere, placeOfTask, silenceOf } from 'utils/machines';
import { ownerNeed, type OwnerNeed } from 'utils/ownerNeed';
import { filledDraftOf, FOCUS_COMPOSER, paths, wantsNewTask } from 'utils/paths';
import { placeLine } from 'utils/push';
import { cardLines, taskLine, workingSince } from 'utils/taskLine';
import { isOver, taskStatus } from 'utils/taskStatus';
import { COLUMN_GROUPS, toBoard } from './board';
import cssClasses from './Board.scss';
import { Loading } from './Board.skeleton';
import { BoardColumn } from './components/BoardColumn';
import { NewTask } from './components/NewTask';

const TICK_MS = 30_000;

/** What the button on a card says, by what the task waits for. A report is read before it is accepted. */
const ACTIONS: Record<OwnerNeed['kind'], string> = {
  question: 'board.action.answer',
  approval: 'board.action.decide',
  merge: 'board.action.review',
  close: 'board.action.result',
  blocked: 'board.action.open',
  stuck: 'board.action.open',
  left: 'board.action.open',
  declined: 'board.action.open',
  failed: 'board.action.open',
};

/** Since when it has been in the state it shows: only where the daemon names a moment for it. */
const sinceOf = (task: TaskView, need: OwnerNeed | null, data: ProjectData): Ms | null => {
  if (need) return need.kind === 'question' ? need.question.createdAt : need.kind === 'approval' || need.kind === 'merge' ? need.approval.createdAt : null;
  if (task.state === 'running') return workingSince(task, data.sessions);
  if (task.state !== 'verifying' && task.state !== 'merging') return null;
  return data.gateRuns.find(run => run.taskId === task.id && run.status === 'running')?.startedAt ?? null;
};

function Columns({ data, push }: { data: ProjectData; push: PushView | null }) {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts ?? [];
  const { linkTo } = useTaskAddress();
  const system = useLiveSystem();
  const now = useNow(TICK_MS);
  const { machines } = useMachines();
  // A copy to read: whoever opens a task finds nothing to decide there.
  const canDecide = decidesHere(data.project);
  const { columns, cancelled } = toBoard(data);

  const dependencies = (task: TaskView) =>
    // While it waits for them, the reason names them already.
    task.wait.some(reason => reason.code === 'dependency' || reason.code === 'dependency_cancelled')
      ? []
      : task.dependsOn.flatMap(id => {
          const other = data.tasks.find(row => row.id === id);
          if (!other) return [];
          return [isTaskDone(other.state) ? t('board.dependency_done', { title: other.title }) : other.title];
        });

  const card = (task: TaskView) => {
    const need = ownerNeed(task, data);
    const place = placeLine(task, push);
    const silence = need ? null : silenceOf(task, machines, now);
    return (
      <TaskCard
        task={task}
        to={linkTo(task.id)}
        status={need ? 'needs_you' : taskStatus(task)}
        roleTitle={data.roles.find(role => role.name === task.role)?.title ?? task.role}
        accountName={isOver(task) ? undefined : accounts.find(account => account.id === task.accountId)?.alias}
        machineId={placeOfTask(task, data.gateRuns)}
        notice={silence ?? undefined}
        lines={[...(silence ? [] : cardLines(taskLine(task, need, data, system, now))), ...(place ? [place] : [])]}
        dependsOn={isOver(task) ? [] : dependencies(task)}
        since={sinceOf(task, need, data)}
        action={need && canDecide ? t(need.kind === 'close' && task.kind === 'report' ? 'board.action.report' : ACTIONS[need.kind]) : undefined}
      />
    );
  };

  return (
    <div className={cssClasses.board}>
      {/* Highlighted, so it is there only when something is in it. */}
      {COLUMN_GROUPS.filter(([first]) => first !== 'needs_you' || columns.needs_you.length > 0).map(group => (
        <div key={group[0]} className={cssClasses.group}>
          {group.map(column => (
            <BoardColumn
              key={column}
              column={column}
              tasks={columns[column]}
              cancelled={column === 'done' ? cancelled : undefined}
              note={column === 'review' && data.project.leadReviews ? t('board.review_empty') : undefined}
              renderTask={card}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function BoardPage({ projectId }: { projectId: Id }) {
  const { t } = useTranslation();
  const { project: data, error } = useProject(projectId);
  const { push, current, busy: isStarting, send } = usePush(projectId);
  const location = useLocation();
  const navigate = useNavigate();
  const worker = useLiveSystem()?.slots.worker;
  const { machines } = useMachines();
  const [isAdding, setIsAdding] = React.useState(() => wantsNewTask(location.state));
  /** Which draft the form shows. Null: the one that the owner writes there by themselves. */
  const [filledDraft, setFilledDraft] = React.useState(() => filledDraftOf(location.state));

  // Taken from the address once. Left there, a reload or the back button would open the form again.
  // It can also come while the board is on screen, from the command search.
  React.useEffect(() => {
    if (!wantsNewTask(location.state)) return;
    setIsAdding(true);
    setFilledDraft(filledDraftOf(location.state));
    void navigate(location, { replace: true, state: null });
  }, [location, navigate]);

  if (!data) {
    return (
      <AppFrame title={t('board.title')} projectId={error ? undefined : projectId}>
        {error ? <EmptyPlaceholder icon={CircleX} isProblem message={t(error === 'not_found' ? 'board.not_found' : 'board.failed')} className={cssClasses.fill} /> : <Loading />}
      </AppFrame>
    );
  }

  const { progress } = data.project;
  const newTask = (
    <Button
      kind="primary"
      icon={<Plus size={14} strokeWidth={1.75} aria-hidden />}
      onClick={() => {
        setFilledDraft(null);
        setIsAdding(true);
      }}
    >
      {t('board.new.open')}
    </Button>
  );
  const canDecide = decidesHere(data.project);
  const helpers = allSlots(machines.filter(({ id }) => data.project.helpers?.some(({ machineId }) => machineId === id)));
  const isEmpty = data.tasks.length === 0;
  // Closed and cancelled tasks aren't counted, so there can be tasks and nothing to count.
  const counts =
    progress.total === 0
      ? undefined
      : worker
        ? t('board.subtitle_workers', { ...progress, used: worker.inUse, slots: worker.total })
        : t('board.subtitle', { ...progress });
  const description = counts && helpers ? `${counts} ${t('board.subtitle_helpers', { used: helpers.used, slots: helpers.total })}` : counts;

  return (
    <AppFrame title={t('board.title')} description={isEmpty ? undefined : description} actions={canDecide ? newTask : undefined} projectId={projectId} isFullWidth>
      <div className={cssClasses.page}>
        {canDecide && <PushLine project={data.project} push={push} busy={isStarting} onPush={send} />}
        {isEmpty ? (
          <EmptyPlaceholder
            icon={SquareKanban}
            title={t('board.empty_title')}
            message={t('board.empty')}
            cta={canDecide ? { message: t('board.to_manager'), action: () => navigate(paths.role(projectId, LEAD_ROLE), { state: FOCUS_COMPOSER }) } : undefined}
            className={cssClasses.fill}
          />
        ) : (
          <Columns data={data} push={current} />
        )}
      </div>
      {isAdding && canDecide && (
        <NewTask key={filledDraft} draftKey={filledDraft ?? undefined} project={data.project} roles={data.roles} tasks={data.tasks} onClose={() => setIsAdding(false)} />
      )}
    </AppFrame>
  );
}

/** All tasks of a project, by what the owner needs to know about them. */
export function Board() {
  const { projectId = '' } = useParams<{ projectId: string }>();
  return <BoardPage key={projectId} projectId={projectId} />;
}
