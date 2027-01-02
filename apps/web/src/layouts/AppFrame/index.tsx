import { DIRECT_ROLE, LEAD_ROLE, roleAddress, type AgentAddress, type Id } from '@orc/contracts';
import { AgentsPanel } from 'components/AgentsPanel';
import { BrowserPanel } from 'components/BrowserPanel';
import { ConnectionNotice } from 'components/ConnectionNotice';
import { DemoMark } from 'components/DemoMark';
import { FilesPanel } from 'components/FilesPanel';
import type { Facts } from 'components/Facts';
import { GoToFile } from 'components/GoToFile';
import { MainStrip } from 'components/MainStrip';
import { NeedsYou } from 'components/NeedsYou';
import { OpenMenu } from 'components/OpenMenu';
import { TaskProgress } from 'components/TaskProgress';
import { TerminalPanel } from 'components/TerminalPanel';
import { WorkstationRail } from 'components/WorkstationRail';
import { useEnvironment } from 'hooks/useEnvironment';
import { useConnection, useNotes, useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import type { Place } from 'hooks/useSidePanel';
import { useSystem } from 'hooks/useSystem';
import { Workspace } from 'layouts/Workspace';
import { BrainCircuit, FolderTree, Globe, MessagesSquare, Monitor, Network, NotebookText, SlidersHorizontal, SquareKanban, SquareTerminal, Users } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { attentionList } from 'utils/attention';
import { desktopPreview } from 'utils/desktop';
import { paths } from 'utils/paths';
import { progressStatuses } from 'utils/progress';
import { Sidebar } from './components/Sidebar';

const ICON = { size: 20, strokeWidth: 1.75 } as const;
const TAB_ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** The workspace with everything around a page filled in. Every page behind the pairing uses it. */
export function AppFrame({ projectId, sessionId = null, chat, facts, subtitle, tools, ...page }: AppFrame.Props) {
  const { t } = useTranslation();
  const overview = useOverview();
  const { connection } = useConnection();
  const system = useSystem();
  const { isLocal } = useEnvironment();
  const { notes } = useNotes(null);
  const { handovers } = useMachines();
  const project = overview?.projects.find(row => row.id === projectId);
  const statuses = overview && project ? progressStatuses(overview.tasks.filter(task => task.projectId === project.id), overview, project.progress.merged) : [];
  const open = statuses.filter(status => status !== 'done').length;
  const { taskId } = page;
  const to = chat ?? roleAddress(project?.mode === 'direct' ? DIRECT_ROLE : LEAD_ROLE);
  const places = React.useMemo(
    (): Place[] => [
      ...(projectId
        ? [
            { id: 'agents' as const, label: t('sidePanel.agents'), icon: <Users {...TAB_ICON} />, content: <AgentsPanel projectId={projectId} sessionId={sessionId} facts={facts} /> },
            ...(desktopPreview() ? [{ id: 'browser' as const, label: t('sidePanel.browser'), icon: <Globe {...TAB_ICON} />, content: <BrowserPanel projectId={projectId} to={to} />, isFull: true }] : []),
            { id: 'files' as const, label: t('sidePanel.files'), icon: <FolderTree {...TAB_ICON} />, content: <FilesPanel projectId={projectId} taskId={taskId} />, isFull: true },
            // A shell can do anything on the PC, so the daemon gives one to nobody else.
            ...(isLocal === true ? [{ id: 'terminal' as const, label: t('sidePanel.terminal'), icon: <SquareTerminal {...TAB_ICON} />, content: <TerminalPanel key={projectId} projectId={projectId} taskId={taskId} /> }] : []),
          ]
        : []),
      { id: 'workstation', label: t('sidePanel.workstation'), icon: <Monitor {...TAB_ICON} />, content: <WorkstationRail /> },
    ],
    [projectId, sessionId, taskId, facts, to, isLocal, t],
  );

  // One line per section of a project, the work first and then its settings. Below 960px the first
  // three are in the bottom bar.
  const navItems: Workspace.NavItem[] = projectId
    ? [
        {
          to: paths.lead(projectId),
          label: t('sidebar.chat'),
          icon: <MessagesSquare {...ICON} />,
          end: true,
          // The conversations with other roles and with workers are chats too.
          also: [`/projects/${projectId}/roles`, `/projects/${projectId}/sessions`],
        },
        { to: paths.board(projectId), label: t('board.nav'), icon: <SquareKanban {...ICON} />, badge: open > 0 ? String(open) : undefined },
        { to: paths.map(projectId), label: t('teamMap.nav'), icon: <Network {...ICON} /> },
        { to: paths.brain(projectId), label: t('brain.nav'), icon: <BrainCircuit {...ICON} /> },
        { to: paths.team(projectId), label: t('team.nav.team'), icon: <Users {...ICON} />, separated: true },
        { to: paths.memory(projectId), label: t('team.nav.memory'), icon: <NotebookText {...ICON} /> },
        { to: paths.projectSettings(projectId), label: t('team.nav.project'), icon: <SlidersHorizontal {...ICON} /> },
      ]
    : [];

  return (
    <Workspace
      {...page}
      place={project?.name ?? page.place}
      subtitle={subtitle ?? project?.name}
      tools={
        <>
          <DemoMark />
          {project && <OpenMenu key={project.id} project={project} />}
          {tools}
        </>
      }
      progress={statuses.length > 0 && <TaskProgress statuses={statuses} isAway={connection === 'offline'} />}
      navItems={navItems}
      sidebar={<Sidebar projectId={projectId} />}
      places={places}
      banner={
        <>
          <ConnectionNotice />
          <MainStrip project={project} />
          {projectId && <GoToFile key={projectId} projectId={projectId} taskId={taskId} />}
          {overview && <NeedsYou items={attentionList(overview, system?.resourceBlock ?? null, notes ?? [], handovers)} overview={overview} />}
        </>
      }
    />
  );
}

export namespace AppFrame {
  export interface Props extends Pick<Workspace.Props, 'title' | 'subtitle' | 'place' | 'description' | 'actions' | 'tools' | 'isStream' | 'hasOwnHeading' | 'isTitleShown' | 'isFullWidth' | 'taskId' | 'children'> {
    /** The project the page belongs to, if any. */
    projectId?: Id;
    /** The chat on the page, whose agent's own steps come first in the side panel. */
    sessionId?: Id | null;
    /** Whose message box gets what the owner marks in the browser. Default: the project's own chat. */
    chat?: AgentAddress;
    /** What that chat runs with. Keep the same array while nothing changes. */
    facts?: readonly Facts.Fact[];
    children?: React.ReactNode;
  }
}
