import { effortOfTask, modelOfTask, type AccountView, type HoldView, type Id, type ReviewFlag, type Role, type Sha, type TaskDetail, type TaskView } from '@orc/contracts';
import { AccountLine } from 'components/AccountLine';
import { ApprovalCard } from 'components/ApprovalCard';
import { Elapsed } from 'components/Elapsed';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { MachineMark } from 'components/MachineMark';
import { OpenMenu } from 'components/OpenMenu';
import { QuestionCard } from 'components/QuestionCard';
import { ReviewSwitch } from 'components/ReviewSwitch';
import { SidePanel } from 'components/SidePanel';
import { TaskState } from 'components/TaskState';
import { TodoList } from 'components/TodoList';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { Skeleton } from 'components/ui/Skeleton';
import { useDecisions } from 'hooks/useDecisions';
import { useLineComments } from 'hooks/useLineComments';
import { useConnection, useOverview, useProject } from 'hooks/useLive';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import { usePush } from 'hooks/usePush';
import { useReviewChoice } from 'hooks/useReviewChoice';
import { useLiveSystem } from 'hooks/useSystem';
import { useTaskDetail } from 'hooks/useTaskDetail';
import { CircleX, MessageSquareText, TriangleAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { checkLines, checksOf } from 'utils/checkResults';
import { movementOf, movingSince } from 'utils/going';
import type { ProjectData } from 'utils/liveViews';
import { effortName } from 'utils/effort';
import { decidesHere, isLeftBehind, placeOfTask, reviewLine, silenceOf } from 'utils/machines';
import { modelName } from 'utils/models';
import { ownerNeed } from 'utils/ownerNeed';
import { paths, wantsChanges } from 'utils/paths';
import { placeLine } from 'utils/push';
import { lineText, taskLine, waitOf } from 'utils/taskLine';
import { stateLabel } from 'utils/fixing';
import { takenBackBy } from 'utils/takenBack';
import { taskTodo } from 'utils/todoProgress';
import { isOver, isUnchanged, taskStatus, type TaskStatus } from 'utils/taskStatus';
import { formatUntil } from 'utils/waitText';
import { ActionBar } from './components/ActionBar';
import { actionsFor } from './components/ActionBar/actions';
import { Changes, WorkChanges } from './components/Changes';
import { Checks } from './components/Checks';
import { History } from './components/History';
import { LeftBehind } from './components/LeftBehind';
import { Overview } from './components/Overview';
import { Place } from './components/Place';
import { PushSwitch } from './components/PushSwitch';
import { Workspace } from './components/Workspace';
import { decidedBy, merge, taskHistory } from './history';
import cssClasses from './TaskPanel.scss';

const TICK_MS = 30_000;
/** Several events often belong to one change, such as the end of a turn. */
const SETTLE_MS = 300;

const VIEWS = ['task', 'changes', 'checks', 'history'] as const;
type View = (typeof VIEWS)[number];
/** Without a commit there are no changes and no checks, and an empty view would look like something is missing. A report never has one. */
const UNCHANGED_VIEWS: readonly View[] = ['task', 'history'];

/** Something the owner did that keeps the task waiting: it ends here as well as under "Needs you". */
function Hold({ hold, now }: { hold: HoldView; now: number }) {
  const { t } = useTranslation();
  const { busy, releaseHold } = useDecisions();
  return (
    <div className={cssClasses.hold}>
      <span className={cssClasses.grow}>
        {t(`needs.hold.${hold.kind}`)}
        {hold.expiresAt !== null && ` · ${t('taskPanel.until', { time: formatUntil(hold.expiresAt, now) })}`}
      </span>
      <Button size="sm" loading={busy} onClick={() => void releaseHold(hold.id)}>
        {t('taskPanel.release')}
      </Button>
    </div>
  );
}

function Flags({ flags }: { flags: readonly ReviewFlag[] }) {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.flags}>
      <p className={cssClasses['flags-title']}>
        <TriangleAlert size={16} strokeWidth={1.75} aria-hidden />
        {t('taskPanel.flags.title')}
      </p>
      <ul>
        {flags.map(flag => (
          <li key={`${flag.kind}:${flag.path}`}>
            {t(`taskPanel.flags.kind.${flag.kind}`)}: <code>{flag.path}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The model a task really gets, once somebody has chosen one, and that choice where it doesn't count. */
function Model({ task, role, accounts }: { task: TaskView; role: Role | undefined; accounts: readonly AccountView[] }) {
  const { t } = useTranslation();
  const { model: chosen } = task;
  if (chosen === null) return null;
  const used = modelOfTask(task, role?.bindings ?? [], id => accounts.find(row => row.id === id)?.models ?? []);
  // Without an account yet, nobody knows what it gets instead.
  if (used === null && task.accountId === null) return null;
  // The task's own account first: it has the name even when others know the id differently.
  const known = [...accounts].sort((a, b) => Number(b.id === task.accountId) - Number(a.id === task.accountId)).flatMap(row => row.models);
  return (
    <span>
      {t('taskPanel.model')} {used === null ? t('taskPanel.model_usual') : modelName(used, known)}
      {used !== chosen && ` (${t('taskPanel.model_chosen')} ${modelName(chosen, known)})`}
    </span>
  );
}

/** The same for its effort. */
function Effort({ task, role, accounts }: { task: TaskView; role: Role | undefined; accounts: readonly AccountView[] }) {
  const { t } = useTranslation();
  const { effort: chosen } = task;
  if (chosen === null) return null;
  const used = effortOfTask(task, role?.bindings ?? [], id => accounts.find(row => row.id === id)?.models ?? []);
  if (used === null && task.accountId === null) return null;
  const known = [...accounts].sort((a, b) => Number(b.id === task.accountId) - Number(a.id === task.accountId)).flatMap(row => row.models);
  return (
    <span>
      {t('taskPanel.effort')} {used === null ? t('taskPanel.effort_usual') : effortName(used, null, known)}
      {used !== chosen && ` (${t('taskPanel.model_chosen')} ${effortName(chosen, null, known)})`}
    </span>
  );
}

/** Asks for the detail again when the live data says that something about the task has changed. */
const useFollow = (data: ProjectData, task: TaskView, refetch: () => Promise<unknown>) => {
  const { id } = task;
  const version = JSON.stringify([
    task.updatedAt,
    task.state,
    task.headSha,
    data.gateRuns.filter(run => run.taskId === id).map(run => [run.id, run.status]),
    data.sessions.filter(session => session.taskId === id).map(session => [session.id, session.runningTurn?.id, session.endedAt]),
    data.questions.filter(question => question.taskIds.includes(id)).map(question => question.id),
    data.approvals.filter(approval => approval.taskId === id).map(approval => [approval.id, approval.lead?.did]),
    data.queuedMessages.filter(message => message.taskId === id).map(message => [message.id, message.body, message.pictures?.map(picture => picture.id)]),
  ]);
  const seen = React.useRef(version);

  React.useEffect(() => {
    if (seen.current === version) return;
    const timer = setTimeout(() => {
      seen.current = version;
      void refetch();
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [version, refetch]);
};

function Loaded({ detail, refetch, data, open, onClose, onExited }: LoadedProps) {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts ?? [];
  const system = useLiveSystem();
  const now = useNow(TICK_MS);
  const { machines } = useMachines();
  const nameOf = useMachineName();
  // Otherwise this is a copy to read, and the daemon refuses every change.
  const canDecide = decidesHere(data.project);
  // A link from an approval card asks for the changes right away.
  const { state, pathname } = useLocation();
  const [chosenView, setView] = React.useState<View>(wantsChanges(state) ? 'changes' : 'task');
  const task = data.tasks.find(row => row.id === detail.task.id) ?? detail.task;
  const unchanged = isUnchanged(task);
  const isReport = task.kind === 'report';
  const views = unchanged || isReport ? UNCHANGED_VIEWS : VIEWS;
  // Its folder can only be read on this computer, and after the end of a turn everything in it is committed.
  const hasWork = !isReport && task.state === 'running' && task.worktree !== null && (task.machineId ?? null) === null;
  const [wantsHandedIn, setWantsHandedIn] = React.useState(false);
  const view = views.includes(chosenView) ? chosenView : 'task';
  useFollow(data, task, refetch);
  const { connection } = useConnection();
  const { busy: isChoosing, chooseForTask } = useReviewChoice();
  const { push, current } = usePush(task.projectId);

  // What is on screen stays until the owner asks for the newer one: an approval must never
  // count for changes that slipped in while the older ones were being read.
  const [shownSha, setShownSha] = React.useState<Sha | null>(task.headSha);
  if (shownSha === null && task.headSha !== null) setShownSha(task.headSha);
  // The same for a report. One that was withdrawn is gone, because nobody can accept it any more.
  const [readReport, setReadReport] = React.useState(detail.report);
  const report = detail.report && (readReport ?? detail.report);
  if (report !== readReport) setReadReport(report);
  const isOutdated = isReport ? report?.id !== detail.report?.id : task.headSha !== null && shownSha !== task.headSha;
  const [isStale, setIsStale] = React.useState(false);
  const { comments, written, write, remove, clear } = useLineComments(task.id);

  const showNewest = async () => {
    const newest = await refetch();
    setShownSha(newest?.task.headSha ?? task.headSha);
    setReadReport(newest ? newest.report : detail.report);
  };

  const sessions = merge(detail.sessions, data.sessions.filter(session => session.taskId === task.id));
  const gateRuns = merge(detail.gateRuns, data.gateRuns.filter(run => run.taskId === task.id));
  const openQuestions = data.questions.filter(question => question.taskIds.includes(task.id));
  const answered = detail.questions.filter(question => question.answer !== null && !openQuestions.some(open => open.id === question.id));
  const approvals = data.approvals.filter(approval => approval.taskId === task.id);
  const recommendation = approvals.flatMap(({ detail }) => (detail.kind === 'merge' ? (detail.recommendation ?? []) : []))[0];
  const holds = data.holds.filter(
    hold => (hold.taskId === task.id || hold.taskId === null) && (hold.kind === 'owner_paused' || hold.kind === 'owner_testing'),
  );
  const decided = (by: ReturnType<typeof decidedBy>) => detail.requests?.filter(request => decidedBy(request) === by).length ?? 0;
  const byManager = decided('manager');
  const unanswered = decided('nobody');
  const need = ownerNeed(task, data);
  const status: TaskStatus = need ? 'needs_you' : taskStatus(task);
  const isAway = connection === 'offline';
  const movement = isAway ? null : movementOf(task, data);
  const hasGates = data.project.config.gates.length > 0;
  const sessionId = task.sessionId ?? sessions.reduce((a, b) => (a && a.createdAt > b.createdAt ? a : b), sessions[0])?.id;
  const account = accounts.find(row => row.id === task.accountId);
  const role = data.roles.find(row => row.name === task.role);
  const reviewer = task.reportsToOwner ? '_yours' : task.leadReviews ? '' : '_chosen';
  const reviewHint = isReport ? `review_hint_report${reviewer}` : !hasGates ? 'review_hint_unchecked' : `review_hint${reviewer}`;
  const over = isOver(task);
  const todo = isAway ? null : taskTodo(task, data.sessions);
  const chat = sessionId && paths.session(task.projectId, sessionId);
  // A question is on its card below, so the line would only repeat it.
  const place = placeLine(task, current);
  const machineId = placeOfTask(task, gateRuns);
  // Without helpers everything runs here, and nobody has to be told.
  const isNamedHere = machineId === undefined && (data.project.helpers?.length ?? 0) > 0 && (task.state === 'running' || task.state === 'verifying' || task.state === 'merging');
  const silence = need ? null : silenceOf(task, machines, now);
  const isLeft = isLeftBehind(task);
  const makers = over ? [] : (task.makers ?? []);
  // The card or the box says it already.
  const lines = need?.kind === 'question' || need?.kind === 'approval' || need?.kind === 'merge' || isLeft ? [] : silence ? [silence] : task.state === 'review' ? waitOf(task, data, system, now) : taskLine(task, need, data, system, now);
  const actions = canDecide ? actionsFor(task, need, data.holds.some(hold => hold.kind === 'base_blocked' && hold.taskId === task.id), takenBackBy(data.tasks, task.id) !== undefined) : [];
  // Where work goes online by itself, there is nothing to allow or to add to a merge.
  const asksToPush = !isReport && push !== null && push.remote !== null && data.project.pushPolicy === 'ask';
  // A permission that is there can always be taken back.
  const canAllowPush = canDecide && (task.mayPush || (asksToPush && (!over || (task.state === 'merged' && push.taskIds.includes(task.id)))));
  const dependents = data.tasks.filter(row => row.dependsOn.includes(task.id) && !isOver(row)).map(row => row.title);

  return (
    <SidePanel
      open={open}
      title={task.title}
      onClose={onClose}
      onExited={onExited}
      actions={
        actions.length > 0 && (
          <ActionBar
            task={task}
            actions={actions}
            push={asksToPush ? push : null}
            shownSha={shownSha}
            isOutdated={isOutdated}
            reportId={report?.id ?? null}
            dependents={dependents}
            comments={written}
            onRemoveComment={remove}
            onCommentsDone={clear}
            onStale={() => {
              setIsStale(true);
              setView(isReport ? 'task' : 'changes');
              void showNewest();
            }}
          />
        )
      }
    >
      <div className={cssClasses.body}>
        <div className={cssClasses.facts}>
          <TaskState status={status} label={stateLabel(task, status, t)} isMoving={movement !== null} isStill={isAway} />
          {isReport && <Badge>{t('task.report')}</Badge>}
          <span>{role?.title ?? task.role}</span>
          {(machineId !== undefined || isNamedHere) && <MachineMark machineId={machineId ?? null} />}
          {account && <AccountLine account={account} />}
          {/* About its next turn, so nothing is claimed about a finished task. Its conversation says what the last one ran with. */}
          {!over && <Model task={task} role={role} accounts={accounts} />}
          {!over && <Effort task={task} role={role} accounts={accounts} />}
          {movement && <Elapsed since={movingSince(task, gateRuns)} label={t(movement === 'working' ? 'taskPanel.working_for' : 'board.for')} />}
          <span className={cssClasses.ways}>
            {task.worktree !== null && <OpenMenu project={data.project} taskId={task.id} className={cssClasses.open} />}
            {chat && chat !== pathname && (
              <Link className={cssClasses.conversation} to={chat}>
                <MessageSquareText size={14} strokeWidth={1.75} aria-hidden />
                {t('taskPanel.conversation')}
              </Link>
            )}
          </span>
        </div>
        <Workspace task={task} base={data.project.baseBranch} session={sessions.find(({ id }) => id === sessionId)} models={account?.models ?? []} />
        {lines.map(line => {
          const text = lineText(line, t);
          return (
            <p key={text} className={cssClasses.line}>
              {text}
            </p>
          );
        })}
        {isLeft && canDecide && (
          <LeftBehind
            task={task}
            shownSha={shownSha}
            isOutdated={isOutdated}
            onLook={() => setView('changes')}
            onStale={() => {
              setView('changes');
              void showNewest();
            }}
          />
        )}
        {makers.length > 0 && !isLeft && (
          <p className={cssClasses.line}>
            {task.state === 'review' ? t(...reviewLine(makers, gateRuns, task.headSha, hasGates, nameOf)) : t('linked.task.made', { names: makers.map(nameOf).join(', ') })}
          </p>
        )}
        {place && <p className={cssClasses.line}>{lineText(place, t)}</p>}
        {byManager > 0 && <p className={cssClasses.line}>{t('taskPanel.decided_by_manager', { count: byManager })}</p>}
        {unanswered > 0 && <p className={cssClasses.line}>{t('taskPanel.unanswered', { count: unanswered })}</p>}
        {task.state === 'review' && unchanged && <p className={cssClasses.line}>{t('taskPanel.unchanged_hint')}</p>}
        {task.state === 'review' && !unchanged && !isReport && hasGates && (
          <p className={cssClasses.line}>{checkLines(checksOf(data.project.config.gates, gateRuns, [task.headSha])).map(line => lineText(line, t)).join(' ')}</p>
        )}
        {task.state === 'review' && !unchanged && task.lastError === null && (
          <p className={cssClasses.line}>
            {recommendation === undefined
              ? t(`taskPanel.${reviewHint}`)
              : t(recommendation ? 'taskPanel.recommendation_note' : 'taskPanel.recommendation', { note: recommendation })}
          </p>
        )}
        {task.state === 'merging' && need?.kind === 'merge' && <p className={cssClasses.line}>{t('taskPanel.merge_hint')}</p>}
        {task.lastError !== null && (task.state === 'ready' || task.state === 'running') && (
          <p className={cssClasses.note}>{t('taskPanel.sent_back', { reason: task.lastError })}</p>
        )}
        {task.state === 'needs_owner' && <p className={cssClasses.note}>{t('taskPanel.stopped_hint')}</p>}
        {!over && canDecide && holds.map(hold => <Hold key={hold.id} hold={hold} now={now} />)}
        {!over && task.flags.length > 0 && <Flags flags={task.flags} />}
        {canDecide && approvals.filter(({ detail }) => detail.kind !== 'merge').map(approval => <ApprovalCard key={approval.id} approval={approval} />)}
        {canDecide && openQuestions.map(question => (
          <QuestionCard key={question.id} question={question} roles={data.roles} />
        ))}
        {!over && canDecide && !task.reportsToOwner && (
          <ReviewSwitch
            project={data.project}
            task={task}
            checked={task.leadReviews}
            disabled={isChoosing || connection !== 'online'}
            onChange={next => void chooseForTask(task.id, next)}
          />
        )}
        {!over && canDecide && <Place task={task} project={data.project} disabled={connection !== 'online'} />}
        {canAllowPush && <PushSwitch task={task} disabled={connection !== 'online'} />}
        {/* Always present, so a screen reader notices what appears in it. */}
        <div role="status">
          {isOutdated ? (
            <div className={cssClasses.newer}>
              <span className={cssClasses.grow}>{t('taskPanel.newer')}</span>
              <Button size="sm" onClick={() => void showNewest()}>
                {t('taskPanel.newer_show')}
              </Button>
            </div>
          ) : (
            isStale && task.state === 'review' && <div className={cssClasses.newer}>{t(isReport ? 'taskPanel.stale_report' : 'taskPanel.stale')}</div>
          )}
        </div>
        <SegmentedControl
          label={t('taskPanel.view.label')}
          options={views.map(value => ({ value, label: t(`taskPanel.view.${value}`) }))}
          value={view}
          onChange={setView}
          className={cssClasses.views}
        />
        {view === 'task' && todo && (
          <section className={cssClasses.todo}>
            <h3>{t('taskPanel.todo', { done: todo.done, total: todo.total })}</h3>
            <TodoList progress={todo} isLive />
          </section>
        )}
        {view === 'task' && <Overview task={task} detail={detail} report={report} tasks={data.tasks} answered={answered} />}
        {view === 'changes' && hasWork && shownSha !== null && (
          <SegmentedControl
            label={t('taskPanel.changes.which')}
            options={[
              { value: 'now', label: t('taskPanel.changes.now') },
              { value: 'handed_in', label: t('taskPanel.changes.handed_in') },
            ]}
            value={wantsHandedIn ? 'handed_in' : 'now'}
            onChange={which => setWantsHandedIn(which === 'handed_in')}
            className={cssClasses.which}
          />
        )}
        {view === 'changes' && hasWork && !wantsHandedIn && <WorkChanges taskId={task.id} />}
        {view === 'changes' && (!hasWork || wantsHandedIn) && (
          <Changes
            taskId={task.id}
            sha={shownSha}
            onNewer={setShownSha}
            comments={over ? [] : comments}
            canComment={actions.includes('changes') || actions.includes('retry')}
            onWrite={write}
            onRemove={remove}
          />
        )}
        {view === 'checks' && <Checks runs={gateRuns} currentShas={[task.headSha, task.mergeSha, task.stackSha]} hasGates={hasGates} />}
        {view === 'history' && <History entries={taskHistory(task, detail, sessions, gateRuns)} projectId={task.projectId} accounts={accounts} roles={data.roles} />}
      </div>
    </SidePanel>
  );
}

/** What the layout says about the panel, handed down to its frame. */
type Shown = Pick<SidePanel.Props, 'open' | 'onClose' | 'onExited'>;

interface LoadedProps extends Shown {
  detail: TaskDetail;
  refetch: () => Promise<TaskDetail | null>;
  data: ProjectData;
}

/** Needs the task's project, which only the task itself names: an address can point to any task. */
function WithProject({ projectId, ...rest }: Omit<LoadedProps, 'data'> & { projectId: Id }) {
  const { project, error } = useProject(projectId);
  if (project) return <Loaded data={project} {...rest} />;
  const { open, onClose, onExited } = rest;
  return <Waiting title={rest.detail.task.title} error={error !== null} isGone={error === 'not_found'} {...{ open, onClose, onExited }} />;
}

function Waiting({ title, error, isGone, onRetry, ...shown }: WaitingProps) {
  const { t } = useTranslation();
  return (
    <SidePanel {...shown} title={title ?? t('taskPanel.title')}>
      {error ? (
        <EmptyPlaceholder
          icon={CircleX}
          isProblem
          message={t(isGone ? 'taskPanel.not_found' : 'taskPanel.failed')}
          cta={isGone || !onRetry ? undefined : { message: t('taskPanel.try_again'), action: onRetry }}
        />
      ) : (
        <div className={cssClasses.body} role="status" aria-label={t('taskPanel.loading')}>
          <Skeleton shape="title" />
          <Skeleton shape="block" />
          <Skeleton shape="block" />
        </div>
      )}
    </SidePanel>
  );
}

interface WaitingProps extends Shown {
  title?: string;
  error: boolean;
  isGone: boolean;
  onRetry?: () => void;
}

function Panel({ taskId, ...shown }: Shown & { taskId: Id }) {
  const title = useOverview()?.tasks.find(task => task.id === taskId)?.title;
  const { detail, error, refetch } = useTaskDetail(taskId);
  if (detail) return <WithProject projectId={detail.task.projectId} detail={detail} refetch={refetch} {...shown} />;
  return <Waiting title={title} error={error !== null} isGone={error === 'not_found'} onRetry={() => void refetch()} {...shown} />;
}

/**
 * Everything about a task, in the side panel of the layout: beside the page, or over it as a sheet where
 * there is no room for both.
 */
export function TaskPanel({ taskId, isOpen, onClose }: TaskPanel.Props) {
  // Kept after the layout has let go of it, so that a sheet can leave the screen.
  const [shownId, setShownId] = React.useState(isOpen ? taskId : null);
  if (isOpen && taskId !== null && taskId !== shownId) setShownId(taskId);
  if (shownId === null) return null;
  return <Panel key={shownId} taskId={shownId} open={isOpen && taskId !== null} onClose={onClose} onExited={() => setShownId(null)} />;
}

export namespace TaskPanel {
  export interface Props {
    taskId: Id | null;
    isOpen: boolean;
    onClose: () => void;
  }
}
