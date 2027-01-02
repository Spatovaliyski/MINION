import { contactsOf, isOwnersRole, LEAD_ROLE, type Id } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { TaskState } from 'components/TaskState';
import { Skeleton } from 'components/ui/Skeleton';
import { useOverview, useProject } from 'hooks/useLive';
import { useNow } from 'hooks/useNow';
import { CircleX, User } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { OverviewData, ProjectData } from 'utils/liveViews';
import { managerState, needsCount } from 'utils/managerState';
import { paths } from 'utils/paths';
import { progressStatuses } from 'utils/progress';
import { roleNameOf } from 'utils/roleChats';
import type { TaskStatus } from 'utils/taskStatus';
import { useConnectors } from '../../hooks/useConnectors';
import { seatsOf, type Seat } from '../../teamMap';
import { ManagerCard } from '../ManagerCard';
import { RoleCard } from '../RoleCard';
import cssClasses from './ProjectMap.scss';

const TICK_MS = 30_000;

/** What the colours of the map mean, one state for each. */
const LEGEND = ['working', 'checking', 'needs_you', 'waiting', 'done'] as const satisfies readonly TaskStatus[];

function Legend() {
  const { t } = useTranslation();
  const titleId = React.useId();
  return (
    <div className={cssClasses.legend}>
      <p id={titleId} className={cssClasses['legend-title']}>
        {t('teamMap.legend.title')}
      </p>
      <ul aria-labelledby={titleId}>
        {LEGEND.map(status => (
          <li key={status}>
            <TaskState status={status} isIconOnly isStill />
            <span>{t(`teamMap.legend.${status}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Team({ data, overview, showsLegend, isCompact }: { data: ProjectData; overview: OverviewData; showsLegend: boolean; isCompact: boolean }) {
  const { t } = useTranslation();
  const now = useNow(TICK_MS);
  const { project } = data;
  const manager = data.sessions.find(session => session.id === data.leadSessionId);
  const lead = data.roles.find(role => role.name === LEAD_ROLE);
  const first = lead && [...lead.bindings].sort((a, b) => a.rank - b.rank)[0];
  const account = overview.accounts.find(row => row.id === (manager?.accountId ?? first?.accountId));
  const needs = needsCount(overview, project.id);
  const seats = seatsOf(data.roles, data.tasks, data.sessions, overview.accounts);
  const team = seats.filter(seat => !isOwnersRole(seat.role));
  // They work for the owner, so they stand beside the Manager and not below it.
  const owners = seats.filter(seat => isOwnersRole(seat.role));
  const { map, lines } = useConnectors(
    seats.map(seat => `${isOwnersRole(seat.role) ? 'owner' : 'team'}:${seat.role.name}`),
    team.filter(seat => seat.isWorking).map(seat => seat.role.name),
  );

  const card = ({ role, tasks, account: at }: Seat) => (
    <li key={role.name}>
      <RoleCard projectId={project.id} role={role} tasks={tasks} account={at} views={data} now={now} />
    </li>
  );

  return (
    <div ref={map} className={cssClasses.map}>
      {/* Only a picture of what the cards say in words: who reports to whom, and who works right now. */}
      <svg className={cssClasses.lines} aria-hidden>
        {/* Those of who works last, so that they lie on top where lines run together. */}
        {[...lines]
          .sort((a, b) => Number(a.isWorking) - Number(b.isWorking))
          .map(line => (
            <path key={line.key} d={line.path} className={line.isWorking ? cssClasses.working : undefined} />
          ))}
      </svg>
      <div className={cssClasses.you} data-you>
        <User size={16} strokeWidth={1.75} aria-hidden />
        <span className={cssClasses.name}>{t('teamMap.you')}</span>
        {needs > 0 && <span className={cssClasses.needs}>{t('teamMap.needs', { count: needs })}</span>}
      </div>
      <div className={cssClasses.columns} data-columns>
        <div className={cssClasses.team} data-team>
          <ManagerCard
            projectId={project.id}
            name={roleNameOf(data.roles, LEAD_ROLE, t)}
            state={managerState({ ...data, projects: [project] }, project.id)}
            account={account}
            choice={lead?.bindings.find(binding => binding.accountId === account?.id)}
            contacts={lead ? contactsOf(lead, data.roles) : []}
            statuses={progressStatuses(data.tasks, data, project.progress.merged)}
            now={now}
            isCompact={isCompact}
          />
          {team.length === 0 ? (
            <p className={cssClasses.empty}>
              {t('teamMap.no_workers')} <Link to={paths.team(project.id)}>{t('board.new.to_team')}</Link>
            </p>
          ) : (
            <ul className={cssClasses.grid} data-grid>
              {team.map(card)}
            </ul>
          )}
        </div>
        {/* There also while it is empty, so that the maps of all projects line up. */}
        <div className={cssClasses.aside}>
          {owners.length > 0 && <ul className={cssClasses.owners}>{owners.map(card)}</ul>}
          {showsLegend && <Legend />}
        </div>
      </div>
    </div>
  );
}

/** One project's team: you, the Manager with its roles below it, and the roles that report to you. */
export function ProjectMap({ projectId, showName, showsLegend, isCompact }: ProjectMap.Props) {
  const { t } = useTranslation();
  const overview = useOverview();
  const { project: data, error } = useProject(projectId);
  const titleId = React.useId();

  if (!data || !overview) {
    if (error) return <EmptyPlaceholder icon={CircleX} isProblem message={t(error === 'not_found' ? 'board.not_found' : 'teamMap.failed')} />;
    return (
      <div className={cssClasses.loading} role="status" aria-label={t('teamMap.loading')}>
        <Skeleton shape="block" />
        <Skeleton shape="block" />
      </div>
    );
  }

  const team = <Team data={data} overview={overview} showsLegend={showsLegend} isCompact={isCompact} />;
  if (!showName) return team;
  return (
    <section aria-labelledby={titleId} className={cssClasses.section}>
      <div className={cssClasses.heading}>
        <h2 id={titleId}>{data.project.name}</h2>
        <Link to={paths.board(projectId)}>{t('teamMap.to_board')}</Link>
      </div>
      {team}
    </section>
  );
}

export namespace ProjectMap {
  export interface Props {
    projectId: Id;
    /** Off when the page's header names the project already. */
    showName: boolean;
    /** Once on a page is enough. */
    showsLegend: boolean;
    /** A phone or a narrow window. */
    isCompact: boolean;
  }
}
