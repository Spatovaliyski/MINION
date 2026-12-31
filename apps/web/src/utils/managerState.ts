import type { Id, Ms, WaitReason } from '@orc/contracts';
import { attentionList } from './attention';
import type { OverviewData } from './liveViews';
import { isLeadSession } from './roleChats';

/** What a project's Manager is doing. `workers`: it has nothing to do until one of them reports. */
export type ManagerState =
  | { kind: 'working'; since: Ms }
  | { kind: 'paused'; reason: string }
  | { kind: 'waiting'; reasons: WaitReason[] }
  | { kind: 'workers'; count: number }
  | { kind: 'idle' }
  | { kind: 'none' };

type Views = Pick<OverviewData, 'projects' | 'sessions' | 'tasks'>;

export const managerState = ({ projects, sessions, tasks }: Views, projectId: Id): ManagerState => {
  const project = projects.find(row => row.id === projectId);
  const manager = sessions.find(session => isLeadSession(session, projectId));
  if (manager?.runningTurn) return { kind: 'working', since: manager.runningTurn.startedAt };
  if (project && project.leadPausedReason !== null) return { kind: 'paused', reason: project.leadPausedReason };
  if (project && project.leadWait.length > 0) return { kind: 'waiting', reasons: project.leadWait };
  const count = tasks.filter(task => task.projectId === projectId && task.state === 'running' && !task.reportsToOwner).length;
  if (count > 0) return { kind: 'workers', count };
  return { kind: manager ? 'idle' : 'none' };
};

/** How many things in a project only the owner can move on. A pause of the owner's own is no surprise and doesn't count. */
export const needsCount = (overview: OverviewData, projectId: Id): number =>
  attentionList(overview, null).filter(
    item => item.projectId === projectId && !(item.kind === 'hold' && (item.hold.kind === 'owner_paused' || item.hold.kind === 'owner_testing')),
  ).length;
