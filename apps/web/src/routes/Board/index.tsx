import { isTaskDone, LEAD_ROLE, type Id, type Ms, type ProviderId, type PushView, type TaskView } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { PushLine } from 'components/PushLine';
import { TaskCard } from 'components/TaskCard';
import { Button } from 'components/ui/Button';
import type { Menu } from 'components/ui/Menu';
import { useOverview, useProject } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import { usePush } from 'hooks/usePush';
import { useLiveSystem } from 'hooks/useSystem';
import { useTaskActions } from 'hooks/useTaskActions';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { useToast } from 'hooks/useToast';
import { AppFrame } from 'layouts/AppFrame';
import { CircleX, Plus, SquareKanban } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useParams } from 'react-router';
import { checksOf } from 'utils/checks';
import { movementOf, movingSince } from 'utils/going';
import type { ProjectData } from 'utils/liveViews';
import { allSlots, decidesHere, placeOfTask, silenceOf } from 'utils/machines';
import { ownerNeed, type OwnerNeed } from 'utils/ownerNeed';
import { filledDraftOf, FOCUS_COMPOSER, paths, wantsNewTask } from 'utils/paths';
import { placeLine } from 'utils/push';
import { cardLines, taskLine } from 'utils/taskLine';
import { isOver, isParked, taskStatus } from 'utils/taskStatus';
import { COLUMN_GROUPS, toBoard, type Column } from './board';
import cssClasses from './Board.scss';
import { Loading } from './Board.skeleton';
import { BoardColumn } from './components/BoardColumn';
import { NewTask } from './components/NewTask';
import { useCardDrag } from './hooks/useCardDrag';
import { useKeptFocus } from './hooks/useKeptFocus';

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
  return movementOf(task, data) ? movingSince(task, data.gateRuns) : null;
};

function Columns({ data, push }: { data: ProjectData; push: PushView | null }) {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts ?? [];
  const { linkTo } = useTaskAddress();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { busy, setBacklog, clear } = useTaskActions();
  const drag = useCardDrag((id, toBacklog) => void setBacklog(id, toBacklog));
  const system = useLiveSystem();
  const now = useNow(TICK_MS);
  const { machines } = useMachines();
  // A copy to read: whoever opens a task finds nothing to decide there.
  const canDecide = decidesHere(data.project);
  const { columns, cancelled, cleared } = toBoard(data);
  const keptFocus = useKeptFocus(columns.needs_you.length > 0);
  const projectId = data.project.id;

  const dependencies = (task: TaskView) =>
    // While it waits for them, the reason names them already.
    task.wait.some(reason => reason.code === 'dependency' || reason.code === 'dependency_cancelled')
      ? []
      : task.dependsOn.flatMap(id => {
          const other = data.tasks.find(row => row.id === id);
          return other && !isTaskDone(other.state) ? [other.title] : [];
        });

  /** Of the account that has it, or else of the one that would take it first. Once it is over, nobody can tell. */
  const providerOf = (task: TaskView): ProviderId | undefined => {
    if (isOver(task)) return undefined;
    const first = data.roles.find(role => role.name === task.role)?.bindings.toSorted((a, b) => a.rank - b.rank)[0]?.accountId;
    return accounts.find(({ id }) => id === (task.accountId ?? first))?.provider;
  };

  const clearAll = async () => {
    const count = await clear(projectId, true);
    if (count !== null) addToast({ kind: 'success', message: t('board.cleared', { count }) });
  };

  const menuOf = (task: TaskView): Menu.Item[] => {
    const item = (id: string, onSelect: () => unknown) => [{ id, label: t(`board.card.${id}`), disabled: busy, onSelect: () => void onSelect() }];
    if (!canDecide) return [];
    if (task.clearedAt !== undefined) return item('unclear', () => clear(projectId, false, [task.id]));
    if (isOver(task)) return item('clear', () => clear(projectId, true, [task.id]));
    if (isParked(task)) return item('from_backlog', () => setBacklog(task.id, false));
    return task.state === 'ready' ? item('to_backlog', () => setBacklog(task.id, true)) : [];
  };

  const actionOf = (task: TaskView, need: OwnerNeed | null): TaskCard.Props['action'] => {
    if (!canDecide) return undefined;
    if (need) return { label: t(need.kind === 'close' && task.kind === 'report' ? 'board.action.report' : ACTIONS[need.kind]), onPress: () => void navigate(linkTo(task.id)) };
    return isParked(task) ? { label: t('board.start'), busy, onPress: () => void setBacklog(task.id, false) } : undefined;
  };

  const card = (task: TaskView) => {
    const need = ownerNeed(task, data);
    const place = placeLine(task, push);
    const silence = need ? null : silenceOf(task, machines, now);
    const lines = silence ? [] : cardLines(taskLine(task, need, data, system, now));
    // How it ended says more than "Done", so it stands in that place.
    const ending = isOver(task) ? lines[0] : undefined;
    return (
      <TaskCard
        task={task}
        to={linkTo(task.id)}
        status={need ? 'needs_you' : taskStatus(task)}
        statusLine={ending}
        provider={providerOf(task)}
        roleTitle={data.roles.find(role => role.name === task.role)?.title ?? task.role}
        accountName={isOver(task) ? undefined : accounts.find(account => account.id === task.accountId)?.alias}
        machineId={placeOfTask(task, data.gateRuns)}
        notice={silence ?? undefined}
        lines={[...lines.filter(line => line !== ending), ...(place ? [place] : [])]}
        dependsOn={isOver(task) ? [] : dependencies(task)}
        since={sinceOf(task, need, data)}
        checks={checksOf(task, data.gateRuns)}
        action={actionOf(task, need)}
        menu={menuOf(task)}
      />
    );
  };

  const clearButton = canDecide && columns.done.length + cancelled.length > 0 && (
    <Button kind="ghost" size="sm" title={t('board.clear_label')} aria-label={t('board.clear_label')} disabled={busy} onClick={() => void clearAll()}>
      {t('board.clear')}
    </Button>
  );

  /** Nobody needs an empty backlog, except to drop a card there, or an empty list of what waits for them. */
  const isShown = (column: Column) =>
    column === 'needs_you' ? columns.needs_you.length > 0 : column !== 'backlog' || columns.backlog.length > 0 || drag.target === 'backlog';

  return (
    <div className={cssClasses.board} {...keptFocus}>
      {COLUMN_GROUPS.map(group => {
        const shown = group.filter(isShown);
        // A group without a column would still take its share of the width.
        return shown.length === 0 ? null : (
          <div key={group[0]} className={cssClasses.group}>
            {shown.map(column => (
              <BoardColumn
                key={column}
                column={column}
                tasks={columns[column]}
                {...(column === 'done' && { cancelled, cleared, action: clearButton })}
                note={column === 'checking' && data.project.leadReviews ? t('board.checking_empty') : undefined}
                renderTask={card}
                cardProps={canDecide ? drag.cardProps : undefined}
                dropProps={drag.dropProps(column)}
              />
            ))}
          </div>
        );
      })}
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
