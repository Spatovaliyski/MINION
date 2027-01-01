import type { Id } from '@orc/contracts';
import { ConnectionNotice } from 'components/ConnectionNotice';
import { DemoMark } from 'components/DemoMark';
import { MainStrip } from 'components/MainStrip';
import { NeedsYou } from 'components/NeedsYou';
import { OpenMenu } from 'components/OpenMenu';
import { TaskPanel } from 'components/TaskPanel';
import { TaskProgress } from 'components/TaskProgress';
import { WorkstationRail } from 'components/WorkstationRail';
import { useNotes, useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useSystem } from 'hooks/useSystem';
import { Workspace } from 'layouts/Workspace';
import { BrainCircuit, MessagesSquare, Network, NotebookText, SlidersHorizontal, SquareKanban, Users } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { attentionList } from 'utils/attention';
import { paths } from 'utils/paths';
import { progressStatuses } from 'utils/progress';
import { Sidebar } from './components/Sidebar';

const ICON = { size: 20, strokeWidth: 1.75 } as const;

/** The workspace with everything around a page filled in. Every page behind the pairing uses it. */
export function AppFrame({ projectId, subtitle, tools, ...page }: AppFrame.Props) {
  const { t } = useTranslation();
  const overview = useOverview();
  const system = useSystem();
  const { notes } = useNotes(null);
  const { handovers } = useMachines();
  const project = overview?.projects.find(row => row.id === projectId);
  const statuses = overview && project ? progressStatuses(overview.tasks.filter(task => task.projectId === project.id), overview, project.progress.merged) : [];
  const open = statuses.filter(status => status !== 'done').length;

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
    <>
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
        progress={statuses.length > 0 && <TaskProgress statuses={statuses} />}
        navItems={navItems}
        sidebar={<Sidebar projectId={projectId} />}
        rail={<WorkstationRail />}
        banner={
          <>
            <ConnectionNotice />
            <MainStrip project={project} />
            {overview && <NeedsYou items={attentionList(overview, system?.resourceBlock ?? null, notes ?? [], handovers)} overview={overview} />}
          </>
        }
      />
      <TaskPanel />
    </>
  );
}

export namespace AppFrame {
  export interface Props extends Pick<Workspace.Props, 'title' | 'subtitle' | 'place' | 'description' | 'actions' | 'tools' | 'isStream' | 'hasOwnHeading' | 'isTitleShown' | 'isFullWidth' | 'children'> {
    /** The project the page belongs to, if any. */
    projectId?: Id;
    children?: React.ReactNode;
  }
}
