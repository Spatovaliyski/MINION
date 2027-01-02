import { agentRoleOf, DIRECT_ROLE, LEAD_ROLE, roleAddress, taskAddress, type AccountView, type Id, type ProjectView, type SessionView, type TaskView } from '@orc/contracts';
import { AutonomyMenu } from 'components/AutonomyMenu';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import type { Facts } from 'components/Facts';
import type { QuestionCard } from 'components/QuestionCard';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Menu } from 'components/ui/Menu';
import { useArchivedSession } from 'hooks/useArchivedSession';
import { useDecisions } from 'hooks/useDecisions';
import { useConnection, useOverview, useProject, useTimeline } from 'hooks/useLive';
import { useMachineName, useMachines, type Linked } from 'hooks/useMachines';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { useNow } from 'hooks/useNow';
import { useProjectUsage } from 'hooks/useProjectUsage';
import { AppFrame } from 'layouts/AppFrame';
import classnames from 'classnames';
import { CircleX, FlaskConical, MessageSquarePlus } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { dockItems } from 'utils/dockItems';
import { endOfPath } from 'utils/folderName';
import { goingOn, isStill, statusOf } from 'utils/going';
import type { ProjectData } from 'utils/liveViews';
import { decidesHere, silenceOf } from 'utils/machines';
import { isGivenUp, mainNeeds } from 'utils/mainNeed';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { chatStateOf, leadNaming, roleNameOf } from 'utils/roleChats';
import { sessionPlace } from 'utils/sessionPlace';
import { lineText } from 'utils/taskLine';
import { setupOf, setupText } from 'utils/turnSetup';
import { todoProgress } from 'utils/todoProgress';
import { AskPicker } from './components/AskPicker';
import { ChatSetup } from './components/ChatSetup';
import { AwayCard } from './components/AwayCard';
import { Composer } from './components/Composer';
import { ContextMeter } from './components/ContextMeter';
import { FirstTeam } from './components/FirstTeam';
import { LiveRow } from './components/LiveRow';
import { OwnerDock } from './components/OwnerDock';
import { PastDock } from './components/PastDock';
import { PolicyLine } from './components/PolicyLine';
import { Transcript } from './components/Transcript';
import { Welcome } from './components/Welcome';
import { WorkLine } from './components/WorkLine';
import { useOwnerDock } from './hooks/useOwnerDock';
import cssClasses from './Project.scss';
import { Loading } from './Project.skeleton';

const TICK_MS = 30_000;
/** Where a long card takes the room of the team switch. Keep in sync with `.asking` in Project.scss. */
const SHORT_OF_HEIGHT = '(max-height: 860px), (max-width: 959.98px)';
/** Why nothing can be written in a project that this computer doesn't decide about. */
const readOnlyKey = ({ id, main }: ProjectView, { machines, handovers }: Linked): string => {
  if (main?.state !== 'elsewhere') return 'mainComputer.read_only_decide';
  if (!handovers.some(handover => handover.projectId === id && isGivenUp(handover))) return 'mainComputer.read_only';
  return machines.some(machine => machine.id === main.machineId && machine.state === 'unlinked') ? 'mainComputer.read_only_lost' : 'mainComputer.read_only_waits';
};

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

type State = { key: string; reason?: string };

/** What the header says the agent is doing, with the reason when it isn't. */
const stateOf = (data: ProjectData, session: SessionView | undefined, task: TaskView | undefined, role: string): State => {
  if (session?.runningTurn) return { key: 'session.state.working' };
  const chat = chatStateOf(data.project, role);
  if (!task && chat.pausedReason !== null) return { key: 'session.state.paused' };
  const reason = (task ? task.wait : chat.wait)[0]?.text;
  return reason ? { key: 'session.state.waiting', reason } : { key: 'session.state.idle' };
};

/** What starting over is called and does, by whose conversation it is. Without a team a new one is blank. */
const NEW_CHAT: Partial<Record<string, string>> = { [LEAD_ROLE]: 'session.new_chat', [DIRECT_ROLE]: 'session.new_direct_chat' };

/** `chatRole`: whose conversation can start over, null when it has none or this is a worker's. */
function Actions({ data, chatRole }: { data: ProjectData; chatRole: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { busy, startTesting, startNewChat } = useDecisions();
  const [isAsking, setIsAsking] = React.useState(false);
  const roleName = roleNameOf(data.roles, chatRole ?? LEAD_ROLE, t);
  const newChatKey = NEW_CHAT[chatRole ?? LEAD_ROLE] ?? 'session.new_role_chat';
  const naming = { role: roleName, ...leadNaming(data.roles, t) };
  const newChat = t(newChatKey, naming);
  const { id } = data.project;

  return (
    <>
      <Menu
        label={t('session.menu')}
        items={[
          {
            id: 'testing',
            label: t('session.start_testing'),
            icon: <FlaskConical {...ICON} />,
            disabled: busy || data.holds.some(hold => hold.kind === 'owner_testing' && hold.taskId === null),
            onSelect: () => void startTesting(id),
          },
          ...(chatRole !== null
            ? [{ id: 'new-chat', label: newChat, icon: <MessageSquarePlus {...ICON} />, disabled: busy, onSelect: () => setIsAsking(true) }]
            : []),
        ]}
      />
      <Dialog
        open={isAsking}
        title={newChat}
        onClose={() => setIsAsking(false)}
        actions={
          <>
            <Button onClick={() => setIsAsking(false)}>{t('session.cancel')}</Button>
            <Button
              kind="primary"
              loading={busy}
              onClick={async () => {
                if (chatRole === null || !(await startNewChat(id, chatRole))) return;
                setIsAsking(false);
                // To the new chat, ready to be written to. The address can be that of the old one.
                void navigate(paths.role(id, chatRole), { replace: true, state: FOCUS_COMPOSER });
              }}
            >
              {newChat}
            </Button>
          </>
        }
      >
        <p>{t(`${newChatKey}_hint`, naming)}</p>
      </Dialog>
    </>
  );
}

function Conversation({ data, role, accounts, sessionId, session, isArchived }: ConversationProps) {
  const { t } = useTranslation();
  const { connection } = useConnection();
  const linked = useMachines();
  const { machines, handovers } = linked;
  const nameOf = useMachineName();
  const now = useNow(TICK_MS);
  const canDecide = decidesHere(data.project);
  const task = data.tasks.find(row => row.id === session?.taskId);
  const roleName = roleNameOf(data.roles, role, t);
  const naming = leadNaming(data.roles, t);
  const timeline = useTimeline(sessionId);
  // Only the Manager's chat has goals.
  const usage = useProjectUsage(!task && role === LEAD_ROLE ? data.project.id : null, data.sessions);
  const hasEnded = isArchived || (session !== undefined && session.endedAt !== null);
  const account = accounts.find(row => row.id === session?.accountId);
  const recipient = task ? taskAddress(task.id) : roleAddress(role);

  // A message can be older than the session that will read it, and is then in no transcript yet.
  const shown = new Set(timeline.items.flatMap(item => (item.kind === 'message' ? [item.message.id] : [])));
  const chat = chatStateOf(data.project, role);
  const wait = task ? task.wait : chat.wait;
  const pausedReason = task ? null : chat.pausedReason;
  const isAway = connection === 'offline';
  const isDirect = !task && role === DIRECT_ROLE;
  const isOff = !task && data.roles.some(({ name, active }) => name === role && !active);
  const isManagers = !task && role === LEAD_ROLE && !hasEnded;
  // The Manager's chat is where the owner looks, so it has all of the project. Any other one has what its own agent waits for.
  // A project that is offered to this computer has no chat here yet, so each Manager's chat says so.
  const mains = isManagers ? mainNeeds([data.project], handovers).filter(({ kind, projectId }) => kind === 'proposal' || projectId === data.project.id) : [];
  const items = hasEnded
    ? []
    : dockItems(data, isManagers ? null : { address: recipient, taskId: task?.id ?? null, turnId: session?.runningTurn?.id ?? null }, mains).filter(({ kind }) => canDecide || kind === 'main');
  // Of an ended conversation nobody knows, because a task can have changed the computer since.
  const silence = task && !hasEnded ? silenceOf(task, machines, now) : null;
  // These belong to no turn, so no transcript has them.
  const merges = isManagers ? data.approvals.filter(({ detail }) => detail.kind === 'merge' || detail.kind === 'push') : [];
  const dock = useOwnerDock(items, `${data.project.id}/${recipient}`);
  const card = React.useRef<QuestionCard.Handle>(null);
  const composer = React.useRef<Composer.Handle>(null);
  const hasQuestion = dock.inView === 'question';
  // Something that can be long is in view, which needs the height.
  const isBehindCard = dock.inView !== null && dock.inView !== 'task';
  const isShort = useMediaQuery(SHORT_OF_HEIGHT);
  // Nobody knows whether its step still goes on while the PC or the agent's computer doesn't answer.
  const todo = hasEnded || isAway || silence !== null ? null : todoProgress(session);
  // Reported by the composer: a picker outside of it mustn't let a message that is on its way be taken along.
  const [isSending, setIsSending] = React.useState(false);
  // Of a task that goes on, its own sessions show what was sent to it, also those that are over.
  const queued = hasEnded && !task
    ? []
    : data.queuedMessages.filter(message => message.sender === 'owner' && message.recipient === recipient && !shown.has(message.id));

  // A clock that goes on would claim that somebody is watching, and that the agent is heard.
  const running = hasEnded || isAway || silence !== null || !session?.runningTurn ? null : { ...session.runningTurn, usage: todo?.usage };
  const waitsFor = session?.runningTurn ? t('session.receipt.until_turn_ends') : (pausedReason ?? (wait.map(({ text }) => text).join(' · ') || null));

  const runsWith = setupOf(data, { role, session, task, hasEnded }, accounts);

  const hasSetup = !task && !hasEnded && canDecide;
  // A worker's chat has no switch to stand beside, and a hidden switch would take the picker with it. Then it stands beside the hint.
  const isPickerInComposer = task !== undefined || (isBehindCard && isShort);
  const askPicker = (disabled: boolean) => <AskPicker data={data} to={recipient} disabled={disabled} />;

  // A worker's has nothing to say when the number is missing: nobody goes on with that chat.
  const hasMeter = task ? session?.context?.used != null : !hasEnded;
  const meter = hasMeter && session?.context && <ContextMeter context={session.context} provider={account?.provider} />;

  // Nothing was asked for yet, and nothing is on its way.
  const isFirst =
    canDecide && isManagers && !session?.runningTurn && timeline.error === null && !timeline.loading && timeline.items.length === 0 && !timeline.hasOlder && queued.length === 0 && items.length === 0 && data.tasks.length === 0;

  if (timeline.error === 'not_found') return <EmptyPlaceholder icon={CircleX} isProblem message={t('session.not_found')} className={cssClasses.fill} />;

  return (
    <div className={classnames(cssClasses.page, isFirst && cssClasses.first)}>
      {timeline.error !== null && timeline.items.length === 0 ? (
        <EmptyPlaceholder icon={CircleX} isProblem message={t('session.load_failed')} className={cssClasses.fill} />
      ) : timeline.loading ? (
        <Loading />
      ) : isFirst ? (
        <Welcome naming={naming} />
      ) : (
        <Transcript
          sessionId={sessionId}
          timeline={timeline}
          queued={queued}
          merges={merges}
          runningTurnId={session?.runningTurn?.id ?? null}
          now={running}
          waitsFor={waitsFor}
          statusOf={isManagers ? row => statusOf(row, data) : undefined}
          // Whose an archived session was is unknown until it was looked up.
          author={{ name: isArchived && !session ? t('session.agent') : roleName, provider: account?.provider }}
          sessions={data.sessions}
          accounts={accounts}
          tasks={data.tasks}
          roles={data.roles}
          goals={usage?.goals}
          docked={new Set(items.map(({ key }) => key))}
          isLive={!hasEnded}
          onShow={dock.pointTo}
          emptyText={task || isArchived || !canDecide ? t('session.empty_worker') : role === LEAD_ROLE ? t('session.empty_lead', naming) : isDirect ? t('session.empty_direct') : t('session.empty_role', { role: roleName })}
        />
      )}
      <div className={classnames(cssClasses.dock, dock.inView !== null && cssClasses.waiting, isBehindCard && cssClasses.asking)}>
        {isManagers && canDecide && !hasEnded && <AwayCard projectId={data.project.id} tasks={data.tasks} />}
        <WorkLine data={data} isManagers={isManagers && canDecide} hasTask={task !== undefined} todo={todo} isAway={isAway} />
        {running === null && (
          <LiveRow
            wait={hasEnded ? [] : wait}
            silence={silence && lineText(silence, t)}
            paused={canDecide && !hasEnded && pausedReason !== null ? { projectId: data.project.id, role, name: roleName, reason: pausedReason } : null}
          />
        )}
        {hasSetup && (
          <div className={cssClasses.setup}>
            <ChatSetup
              data={data}
              accounts={accounts}
              to={recipient}
              // Without a team there is nobody else to ask, and the switch leads back to it. A role that is off has no message box.
              picker={isDirect || isOff || isPickerInComposer ? undefined : askPicker(isSending)}
            />
          </div>
        )}
        {!hasEnded && (
          <div className={cssClasses.needed}>
            <OwnerDock items={items} dock={dock} data={data} namesAsker={isManagers} handle={card} onEmpty={() => composer.current?.takeFocus()} />
          </div>
        )}
        {!canDecide ? (
          <p className={cssClasses.ended}>
            {t(readOnlyKey(data.project, linked), { name: nameOf(data.project.main?.machineId) })}
          </p>
        ) : hasEnded ? (
          <PastDock data={data} accounts={accounts} session={session} task={task} to={recipient} />
        ) : isOff ? (
          <p className={cssClasses.ended}>{t('chatSetup.off', { name: roleName })}</p>
        ) : (
          <Composer
            key={recipient}
            projectId={data.project.id}
            to={recipient}
            naming={naming}
            picker={isPickerInComposer && !isDirect ? askPicker : undefined}
            onSendingChange={setIsSending}
            approvals={<AutonomyMenu project={data.project} />}
            runningSessionId={session?.runningTurn ? session.id : null}
            isWaiting={wait.length > 0 || pausedReason !== null}
            isBusy={!isStill(goingOn(data, data.project.id))}
            hasQuestion={hasQuestion}
            handle={composer}
            onAnswerKeys={hasQuestion ? () => card.current?.sendByKeys() : undefined}
            isFirst={isFirst}
            isBlocked={isFirst && !accounts.some(({ enabled, status }) => enabled && status === 'ready')}
            taskState={task?.state ?? null}
          />
        )}
        <div className={cssClasses.under}>
          {canDecide && (
            <div className={classnames(cssClasses.line, task && cssClasses.whole)}>
              <PolicyLine project={data.project} task={task} naming={naming} isDirect={isDirect} />
            </div>
          )}
          {/* Everything else about it is in the side panel. */}
          {runsWith && <span className={cssClasses.model}>{setupText(runsWith.setup, runsWith.models, t)}</span>}
          {meter}
        </div>
      </div>
      {isFirst && <FirstTeam project={data.project} roles={data.roles} accounts={accounts} />}
    </div>
  );
}

interface ConversationProps {
  data: ProjectData;
  /** The Manager, the role that is asked, or the one of the task. */
  role: string;
  accounts: readonly AccountView[];
  /** Null while the Manager or the role that is asked has no session yet. */
  sessionId: Id | null;
  /** Undefined for an archived one until it was looked up. */
  session: SessionView | undefined;
  /** The snapshot doesn't list it, so nothing about it is live. */
  isArchived: boolean;
}

/** What the agent of this chat runs with and where, for the side panel. The task of a worker says it there. */
const useChatFacts = (data: ProjectData | null, { role, session, hasTask, hasEnded }: { role: string; session: SessionView | undefined; hasTask: boolean; hasEnded: boolean }): readonly Facts.Fact[] => {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts;
  return React.useMemo(() => {
    if (!data || hasTask) return [];
    const runsWith = setupOf(data, { role, session, task: undefined, hasEnded }, accounts ?? []);
    const { folder } = sessionPlace(data.project, session, undefined);
    const skills = session?.skills.join(', ') ?? '';
    return [
      ...((data.project.helpers?.length ?? 0) > 0 && !hasEnded ? [{ name: t('facts.computer'), value: t('linked.this_computer') }] : []),
      ...(runsWith ? [{ name: t('facts.model'), value: setupText(runsWith.setup, runsWith.models, t) }] : []),
      ...(skills ? [{ name: t('facts.skills'), value: skills }] : []),
      ...(folder ? [{ name: t('facts.folder'), value: endOfPath(folder), full: folder, copy: folder }] : []),
    ];
  }, [data, role, session, hasTask, hasEnded, accounts, t]);
};

/** `namedRole`: from the address. Without it and without a session this is the project's own chat. */
function ProjectPage({ projectId, sessionId, namedRole }: { projectId: Id; sessionId: Id | undefined; namedRole: string | undefined }) {
  const { t } = useTranslation();
  const location = useLocation();
  const overview = useOverview();
  const { connection } = useConnection();
  const { project: data, error } = useProject(projectId);
  const isArchived = data !== null && sessionId !== undefined && !data.sessions.some(row => row.id === sessionId);
  const archived = useArchivedSession(projectId, isArchived ? sessionId : null);

  // A project that was just added can be opened before the overview has it, so only one that
  // disappears from there is gone.
  const isListed = overview?.projects.some(project => project.id === projectId) ?? false;
  const [wasListed, setWasListed] = React.useState(isListed);
  if (isListed && !wasListed) setWasListed(true);
  /** Who answers in the project's own chat. */
  const ownRole = data?.project.mode === 'direct' && data.direct !== null ? DIRECT_ROLE : LEAD_ROLE;
  const askedRole = namedRole ?? ownRole;
  const isRoleGone = data !== null && askedRole !== LEAD_ROLE && !(askedRole === DIRECT_ROLE ? data.direct !== null : data.roles.some(({ name }) => name === askedRole));
  const isGone = error === 'not_found' || (wasListed && !isListed) || isRoleGone;

  const asked = data && (askedRole === LEAD_ROLE ? data.leadSessionId : data.sessions.find(row => row.endedAt === null && row.role === askedRole && row.taskId === null)?.id);
  const shownId = sessionId ?? asked ?? null;
  const session = data?.sessions.find(row => row.id === shownId) ?? archived ?? undefined;
  const task = data?.tasks.find(row => row.id === session?.taskId);
  const hasEnded = isArchived || (session !== undefined && session.endedAt !== null);
  const role = session?.role ?? askedRole;
  const facts = useChatFacts(data, { role, session, hasTask: session?.taskId != null, hasEnded });

  if (isGone || (error !== null && !data)) {
    return (
      <AppFrame title={t('common.app_name')} isStream>
        <EmptyPlaceholder icon={CircleX} isProblem message={t(isGone ? 'session.not_found' : 'session.load_failed')} className={cssClasses.fill} />
      </AppFrame>
    );
  }
  if (!data) {
    return (
      <AppFrame title={t('session.lead')} projectId={projectId} isStream>
        <Loading />
      </AppFrame>
    );
  }

  // One address for one conversation, so that the page and what marks it in the side bar agree.
  if (namedRole === ownRole) return <Navigate to={{ pathname: paths.lead(projectId), search: location.search }} replace state={location.state} />;

  const { key, reason } = hasEnded ? { key: 'session.state.ended' } : stateOf(data, session, task, role);
  const title = task?.title ?? (hasEnded ? (session?.title ?? t('session.earlier')) : roleNameOf(data.roles, role, t));

  return (
    <AppFrame
      title={title}
      // Away from the PC nobody knows what the agent does now.
      subtitle={connection === 'offline' ? data.project.name : t('session.subtitle', { project: data.project.name, state: t(key, { reason }) })}
      tools={decidesHere(data.project) ? <Actions data={data} chatRole={session && !task && !hasEnded ? role : null} /> : undefined}
      projectId={projectId}
      sessionId={shownId}
      // A worker's chat ends with its task, so a mark goes to the project's own.
      chat={task ? undefined : roleAddress(role)}
      taskId={task?.id}
      facts={facts}
      isStream
      // The Chat tab and the switch above the composer say whose the project's own chat is. Any other one has to be named.
      isTitleShown={sessionId !== undefined || namedRole !== undefined}
    >
      {/* A new session starts with its own scroll position. */}
      <Conversation
        key={shownId ?? role}
        data={data}
        role={role}
        accounts={overview?.accounts ?? []}
        sessionId={shownId}
        session={session}
        isArchived={isArchived}
      />
    </AppFrame>
  );
}

/** The project's own chat, with its Manager or an agent alone, or the conversation with `:role`, or with the agent of `:sessionId`. */
export function Project() {
  const { projectId = '', sessionId, role } = useParams<{ projectId: string; sessionId: string; role: string }>();
  return <ProjectPage key={projectId} projectId={projectId} sessionId={sessionId} namedRole={role} />;
}
