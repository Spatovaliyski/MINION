import { agentRoleOf, DIRECT_ROLE, LEAD_ROLE, type Id, type ProjectView, type SessionView } from '@orc/contracts';
import classnames from 'classnames';
import { RemoveProject } from 'components/RemoveProject';
import { TaskState } from 'components/TaskState';
import { IconButton } from 'components/ui/IconButton';
import { Menu } from 'components/ui/Menu';
import { Spinner } from 'components/ui/Spinner';
import { UpdateCard } from 'components/UpdateCard';
import { WorkstationSummary } from 'components/WorkstationSummary';
import { useEarlierSessions } from 'hooks/useEarlierSessions';
import { useConnection, useOverview, useProject } from 'hooks/useLive';
import { useSessionControls } from 'hooks/useSessionControls';
import { useShortcuts } from 'hooks/useShortcuts';
import { useSidebar } from 'hooks/useSidebar';
import { useWorkstation } from 'hooks/useWorkstation';
import type { TFunction } from 'i18next';
import { Archive, ArchiveRestore, Bot, Folder, FolderOpen, History, Keyboard, MessageSquare, Plus, Search, Settings, SquarePen, Trash2, Workflow } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink } from 'react-router';
import { initialsOf } from 'utils/initials';
import type { OverviewData } from 'utils/liveViews';
import { managerState, needsCount, type ManagerState } from 'utils/managerState';
import { ownerNeed } from 'utils/ownerNeed';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { isLeadSession, leadNaming, roleChatsOf, roleNameOf, titleOf, type RoleChat } from 'utils/roleChats';
import { taskStatus, type TaskStatus } from 'utils/taskStatus';
import cssClasses from './Sidebar.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;
/** An icon that stands alone. */
const ICON_ALONE = { ...ICON, size: 16 } as const;

type Worker = { session: SessionView; title: string; status: TaskStatus | null };

/** The open worker sessions of a project with what each is doing. A pending question or approval counts more than the task's state. */
const workersOf = (overview: OverviewData, projectId: Id): Worker[] =>
  overview.sessions
    .filter(session => session.projectId === projectId && session.taskId !== null)
    .map(session => {
      const task = overview.tasks.find(row => row.id === session.taskId);
      const status = task ? (ownerNeed(task, overview) ? 'needs_you' : taskStatus(task)) : null;
      return { session, title: task?.title ?? session.title, status };
    });

const contains = (text: string, search: string) => text.toLowerCase().includes(search);

/** Its first message alone doesn't say who was asked. */
const askedOf = (session: SessionView, t: TFunction) => {
  const agent = agentRoleOf(session);
  if (agent === 'direct') return `${t('sidebar.direct')}: ${session.title}`;
  return agent === 'adviser' ? `${session.role}: ${session.title}` : session.title;
};

/** The conversations with roles, and with the agent that works without the team by what it is called here. */
const chatsOf = (overview: OverviewData, project: ProjectView, t: TFunction): RoleChat[] =>
  roleChatsOf(overview, project).map(chat => (chat.role === DIRECT_ROLE ? { ...chat, title: t('sidebar.direct') } : chat));

const linkClass = ({ isActive }: { isActive: boolean }) => classnames(cssClasses.link, isActive && cssClasses.active);

interface SessionRowProps {
  session: SessionView;
  title: string;
  /** More than fits the row, shown on hover. Default: the title. */
  hint?: string;
  /** Before the title. */
  icon: React.ReactNode;
  /** After it: a state or a word. */
  end?: React.ReactNode;
  archived: boolean;
  onArchived: () => void;
}

function SessionRow({ session, title, hint, icon, end, archived, onArchived }: SessionRowProps) {
  const { t } = useTranslation();
  const { busy, setArchived } = useSessionControls();
  return (
    <li className={cssClasses.row}>
      <NavLink to={paths.conversation(session)} className={linkClass}>
        {icon}
        <span className={cssClasses.title} title={hint ?? title}>
          {title}
        </span>
        {end}
      </NavLink>
      <div className={cssClasses.menu}>
        <Menu
          label={t('sidebar.session_actions', { title })}
          buttonClassName={cssClasses['menu-button']}
          items={[
            {
              id: 'archive',
              label: t(archived ? 'sidebar.restore' : 'sidebar.archive'),
              icon: archived ? <ArchiveRestore {...ICON} /> : <Archive {...ICON} />,
              disabled: busy,
              onSelect: async () => {
                if (await setArchived(session.id, !archived)) onArchived();
              },
            },
          ]}
        />
      </div>
    </li>
  );
}

/** Whose move it is in a conversation with a role. Nothing while it has nothing to do. */
function ChatMark({ chat: { state, reason } }: { chat: RoleChat }) {
  const { t } = useTranslation();
  if (state === 'idle') return null;
  if (state === 'working') return <TaskState status="working" label={t('sidebar.working')} isIconOnly />;
  const word = t(`sidebar.manager.${state}`);
  return <TaskState status={state === 'paused' ? 'needs_you' : 'waiting'} label={reason ? `${word}: ${reason}` : word} isIconOnly />;
}

/** What the owner talks about with a role, and why nobody answers if so. */
function RoleRow({ chat, projectId, onArchived }: { chat: RoleChat; projectId: Id; onArchived: () => void }) {
  const { t } = useTranslation();
  const { role, title, session } = chat;
  const icon = <MessageSquare {...ICON} />;
  const end = <ChatMark chat={chat} />;
  if (session) return <SessionRow session={session} title={title} hint={askedOf(session, t)} icon={icon} end={end} archived={false} onArchived={onArchived} />;
  return (
    <li className={cssClasses.row}>
      <NavLink to={paths.role(projectId, role)} className={linkClass}>
        {icon}
        <span className={cssClasses.title} title={title}>
          {title}
        </span>
        {end}
      </NavLink>
    </li>
  );
}

/** An agent is at work. Offline, nobody knows whether it still is. */
function WorkingMark() {
  const { t } = useTranslation();
  const { connection } = useConnection();
  return connection === 'offline' ? null : <TaskState status="working" label={t('sidebar.working')} isIconOnly />;
}

/** Whose move it is for the Manager. What waits for the owner counts before what the Manager does. */
function ManagerMark({ state, needs }: { state: ManagerState; needs: number }) {
  const { t } = useTranslation();
  if (needs > 0) return <TaskState status="needs_you" label={t('sidebar.needs_you', { number: needs })} isIconOnly />;
  switch (state.kind) {
    case 'working':
      return <WorkingMark />;
    case 'paused':
      return <TaskState status="needs_you" label={`${t('sidebar.manager.paused')}: ${state.reason}`} isIconOnly />;
    case 'waiting':
      return <TaskState status="waiting" label={t('session.state.waiting', { reason: state.reasons.map(reason => reason.text).join(', ') })} isIconOnly />;
    case 'workers':
      // The agents it waits for are at work, so the move is still an agent's.
      return <TaskState status="working" label={t('sidebar.manager.workers')} isIconOnly />;
    default:
      return null;
  }
}

/** The conversations of an unfolded project. */
function Sessions({ project, overview, search, earlier, onArchived }: ProjectGroupProps) {
  const { t } = useTranslation();
  // Only for what the roles are called.
  const roles = useProject(project.id).project?.roles ?? [];
  const lead = overview.sessions.find(session => isLeadSession(session, project.id));
  const leadName = roleNameOf(roles, LEAD_ROLE, t);
  const workers = workersOf(overview, project.id).filter(
    ({ session, title }) => search === '' || contains(title, search) || contains(session.role, search),
  );
  const isDirect = project.mode === 'direct';
  const allChats = chatsOf(overview, project, t);
  const direct = allChats.find(({ role }) => role === DIRECT_ROLE);
  const chats = allChats.filter(chat => (!isDirect || chat !== direct) && (search === '' || contains(chat.title, search) || contains(chat.session?.title ?? '', search)));
  const manager = managerState(overview, project.id);
  const needs = needsCount(overview, project.id);
  // While the project's own chat is the agent's, a Manager with nothing to say only takes up space.
  const isLeadShown = !isDirect || lead !== undefined || manager.kind !== 'none';

  return (
    <ul className={cssClasses.sessions}>
      {isDirect && (search === '' || contains(t('sidebar.direct'), search) || contains(direct?.session?.title ?? '', search)) && (
        <li className={cssClasses.row}>
          <NavLink to={paths.lead(project.id)} end state={direct?.session ? undefined : FOCUS_COMPOSER} className={linkClass}>
            <Bot {...ICON} />
            <span className={cssClasses.title}>{t(direct?.session ? 'sidebar.direct' : 'sidebar.start_direct')}</span>
            {direct && <ChatMark chat={direct} />}
          </NavLink>
        </li>
      )}
      {isLeadShown && (search === '' || contains(leadName, search) || contains(t('session.lead'), search)) && (
        <li className={cssClasses.row}>
          <NavLink to={isDirect ? paths.role(project.id, LEAD_ROLE) : paths.lead(project.id)} end state={lead ? undefined : FOCUS_COMPOSER} className={linkClass}>
            <Workflow {...ICON} />
            <span className={cssClasses.title} title={leadName}>
              {lead ? leadName : t('sidebar.start_lead', leadNaming(roles, t))}
            </span>
            <ManagerMark state={manager} needs={needs} />
          </NavLink>
        </li>
      )}
      {workers.map(({ session, title, status }) => (
        <SessionRow
          key={session.id}
          session={session}
          title={`${titleOf(roles, session.role)}: ${title}`}
          icon={status ? <TaskState status={status} isIconOnly /> : <MessageSquare {...ICON} />}
          archived={false}
          onArchived={onArchived}
        />
      ))}
      {chats.map(chat => (
        <RoleRow key={chat.role} chat={chat} projectId={project.id} onArchived={onArchived} />
      ))}
      {earlier && (earlier.length > 0 || search === '') && (
        <li className={cssClasses.label}>{t(earlier.length > 0 ? 'sidebar.earlier' : 'sidebar.no_earlier')}</li>
      )}
      {earlier?.map(session => (
        <SessionRow
          key={session.id}
          session={session}
          title={askedOf(session, t)}
          icon={<MessageSquare {...ICON} />}
          end={<span className={cssClasses.note}>{t(session.archivedAt !== null ? 'sidebar.archived' : 'sidebar.ended')}</span>}
          archived={session.archivedAt !== null}
          onArchived={onArchived}
        />
      ))}
    </ul>
  );
}

/** What stands for a project that is not unfolded: whose move it is, or `idle` when it is nobody's. */
function ProjectMark({ overview, project, idle = null }: { overview: OverviewData; project: ProjectView; idle?: React.ReactNode }) {
  const state = managerState(overview, project.id);
  const needs = needsCount(overview, project.id);
  const direct = project.mode === 'direct' ? roleChatsOf(overview, project).find(({ role }) => role === DIRECT_ROLE) : undefined;
  if (needs === 0 && direct && direct.state !== 'idle') return <ChatMark chat={direct} />;
  if (needs > 0 || (state.kind !== 'idle' && state.kind !== 'none')) return <ManagerMark state={state} needs={needs} />;
  // The Manager's state says nothing about a role that reports to the owner, or one the owner asked.
  const isAtWork =
    overview.tasks.some(task => task.projectId === project.id && task.state === 'running') ||
    roleChatsOf(overview, project).some(chat => chat.state === 'working');
  return isAtWork ? <WorkingMark /> : idle;
}

function ProjectGroup({ isCurrent, ...props }: ProjectGroupProps & { isCurrent: boolean }) {
  const { t } = useTranslation();
  const { project, overview, search, earlier } = props;
  /** Null until the owner folds or unfolds it. */
  const [chosen, setChosen] = React.useState<boolean | null>(null);
  const [isRemoving, setRemoving] = React.useState(false);
  const row = React.useRef<HTMLDivElement>(null);
  // Only the project on screen starts unfolded, unless something is being looked for in all of them.
  const open = chosen ?? (isCurrent || search !== '' || earlier !== undefined);
  const { merged, total } = project.progress;

  // While searching, a project without a match only takes up space. The names of its roles aren't read
  // for that, so a Manager with a name of its own is found by "Manager".
  const hasMatch =
    search === '' ||
    !!earlier?.length ||
    [project.name, t('session.lead')].some(text => contains(text, search)) ||
    workersOf(overview, project.id).some(({ session, title }) => contains(title, search) || contains(session.role, search)) ||
    chatsOf(overview, project, t).some(({ title, session }) => contains(title, search) || contains(session?.title ?? '', search));
  if (!hasMatch) return null;
  const Icon = open ? FolderOpen : Folder;

  return (
    <section className={cssClasses.group}>
      <div ref={row} className={cssClasses.row}>
        <button type="button" className={classnames(cssClasses.project, open && cssClasses.unfolded)} aria-expanded={open} title={project.rootPath} onClick={() => setChosen(!open)}>
          <Icon {...ICON} />
          <span className={cssClasses.title}>{project.name}</span>
          {!open ? (
            <ProjectMark overview={overview} project={project} idle={<span className={cssClasses.note}>{t('sidebar.manager.idle')}</span>} />
          ) : (
            total > 0 && (
              <span className={cssClasses.note} title={t('sidebar.progress', { merged, total })}>
                {merged}/{total}
              </span>
            )
          )}
        </button>
        <div className={cssClasses.menu}>
          <Menu
            label={t('sidebar.project_actions', { name: project.name })}
            buttonClassName={cssClasses['menu-button']}
            contextRef={row}
            items={[{ id: 'remove', label: t('projectSettings.remove.action'), icon: <Trash2 {...ICON} />, danger: true, onSelect: () => setRemoving(true) }]}
          />
        </div>
      </div>
      <RemoveProject project={project} open={isRemoving} onClose={() => setRemoving(false)} />
      {open && <Sessions {...props} />}
    </section>
  );
}

interface ProjectGroupProps {
  project: ProjectView;
  overview: OverviewData;
  /** Lower-case, empty when not searching. */
  search: string;
  /** Undefined while they are not shown. */
  earlier: SessionView[] | undefined;
  onArchived: () => void;
}

/** The side bar as icons only. Each has its name for a screen reader and on hover. */
function SmallSidebar({ projects, overview, projectId, goalPath, onSearch }: SmallSidebarProps) {
  const { t } = useTranslation();
  const workstation = useWorkstation();
  const shortcuts = useShortcuts();

  return (
    <div className={classnames(cssClasses.sidebar, cssClasses.strip)}>
      <Link to={goalPath} state={FOCUS_COMPOSER} className={classnames(cssClasses.goal, cssClasses.icon)} aria-label={t('sidebar.new_goal')} title={t('sidebar.new_goal')}>
        <SquarePen {...ICON_ALONE} />
      </Link>
      <IconButton className={cssClasses.icon} label={t('sidebar.search')} icon={<Search {...ICON_ALONE} />} onClick={onSearch} />
      <nav className={cssClasses.projects} aria-label={t('sidebar.projects')}>
        {overview &&
          projects.map(project => (
            <Link
              key={project.id}
              to={paths.lead(project.id)}
              className={classnames(cssClasses.icon, cssClasses.initials, project.id === projectId && cssClasses.active)}
              // Not the page: the project's other pages mark it too.
              aria-current={project.id === projectId || undefined}
              title={project.name}
            >
              <span aria-hidden>{initialsOf(project.name) || <Folder {...ICON_ALONE} />}</span>
              <span className={cssClasses.hidden}>{project.name}</span>
              <span className={cssClasses.mark}>
                <ProjectMark overview={overview} project={project} />
              </span>
            </Link>
          ))}
      </nav>
      <footer className={cssClasses.footer}>
        <UpdateCard isSmall />
        {workstation && !workstation.isOpen && <WorkstationSummary isSmall onOpen={workstation.open} />}
        <NavLink to={paths.settings} className={({ isActive }) => classnames(cssClasses.icon, isActive && cssClasses.active)} aria-label={t('sidebar.settings')} title={t('sidebar.settings')}>
          <Settings {...ICON_ALONE} />
        </NavLink>
        {shortcuts && <IconButton className={classnames(cssClasses.icon, cssClasses.keys)} label={t('shortcuts.title')} icon={<Keyboard {...ICON_ALONE} />} onClick={shortcuts.showHelp} />}
      </footer>
    </div>
  );
}

interface SmallSidebarProps {
  projects: readonly ProjectView[];
  overview: OverviewData | null;
  /** The project on screen, if any. */
  projectId: Id | undefined;
  goalPath: string;
  onSearch: () => void;
}

/** The left column: start a goal, find a session, and get to the settings. */
export function Sidebar({ projectId }: Sidebar.Props) {
  const { t } = useTranslation();
  const overview = useOverview();
  const workstation = useWorkstation();
  const shortcuts = useShortcuts();
  const size = useSidebar();
  const isSmall = size?.isSmall ?? false;
  const searchRef = React.useRef<HTMLInputElement>(null);
  /** The field is there only once the side bar is open, so the wish waits for that. */
  const wantsSearch = React.useRef(false);
  const [text, setText] = React.useState('');
  const [showEarlier, setShowEarlier] = React.useState(false);
  const projects = overview?.projects ?? [];
  const search = text.trim().toLowerCase();
  // Searching covers the earlier sessions too, or an old one could never be found.
  const isEarlierShown = showEarlier || search !== '';
  const { sessions: earlier, loading, refetch } = useEarlierSessions(
    projects.map(project => project.id),
    { enabled: isEarlierShown, search },
  );
  const current = projects.find(project => project.id === projectId) ?? projects[0];
  const goalPath = current ? paths.lead(current.id) : paths.newProject;

  React.useEffect(() => {
    if (isSmall || !wantsSearch.current) return;
    wantsSearch.current = false;
    searchRef.current?.focus();
  }, [isSmall]);

  if (size && isSmall) {
    const openSearch = () => {
      wantsSearch.current = true;
      size.open();
    };
    return <SmallSidebar projects={projects} overview={overview} projectId={projectId} goalPath={goalPath} onSearch={openSearch} />;
  }

  return (
    <div className={cssClasses.sidebar}>
      <Link to={goalPath} state={FOCUS_COMPOSER} className={cssClasses.goal}>
        <SquarePen {...ICON} />
        <span>{t('sidebar.new_goal')}</span>
      </Link>
      <label className={cssClasses.search}>
        <Search {...ICON} />
        <input ref={searchRef} type="search" placeholder={t('sidebar.search')} aria-label={t('sidebar.search')} value={text} onChange={event => setText(event.target.value)} />
        {loading && <Spinner size="sm" />}
      </label>
      <div className={cssClasses.heading}>
        <h2>{t('sidebar.projects')}</h2>
        <IconButton
          className={cssClasses.small}
          label={t(showEarlier ? 'sidebar.hide_earlier' : 'sidebar.show_earlier')}
          icon={<History {...ICON} />}
          aria-pressed={showEarlier}
          onClick={() => setShowEarlier(shown => !shown)}
        />
        <Link to={paths.newProject} className={cssClasses.add} aria-label={t('sidebar.add_project')} title={t('sidebar.add_project')}>
          <Plus size={16} strokeWidth={1.75} aria-hidden />
        </Link>
      </div>
      <nav className={cssClasses.projects} aria-label={t('sidebar.projects')}>
        {overview && projects.length === 0 && <p className={cssClasses.none}>{t('sidebar.no_projects')}</p>}
        {overview &&
          projects.map(project => (
            <ProjectGroup
              key={project.id}
              project={project}
              overview={overview}
              search={search}
              isCurrent={project.id === current?.id}
              earlier={isEarlierShown && !loading ? (earlier[project.id] ?? []) : undefined}
              onArchived={refetch}
            />
          ))}
      </nav>
      <footer className={cssClasses.footer}>
        {/* Not in the drawer of a narrow window, whose title row offers it. */}
        {size && <UpdateCard />}
        {/* The open column says all of this and more. */}
        {workstation && !workstation.isOpen && <WorkstationSummary onOpen={workstation.open} />}
        <div className={cssClasses.last}>
          <NavLink to={paths.settings} className={linkClass}>
            <Settings {...ICON} />
            <span>{t('sidebar.settings')}</span>
          </NavLink>
          {shortcuts && <IconButton className={cssClasses.keys} label={t('shortcuts.title')} icon={<Keyboard {...ICON} />} onClick={shortcuts.showHelp} />}
        </div>
      </footer>
    </div>
  );
}

export namespace Sidebar {
  export interface Props {
    /** The project on screen, which gets the new goal. Default: the first one. */
    projectId?: Id;
  }
}
