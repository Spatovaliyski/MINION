import type { Id, Ms, WaitReason } from '@orc/contracts';
import { attentionList } from './attention';
import type { OverviewData } from './liveViews';
import { goingOn, isStill, type Going, type GoingViews } from './going';
import { isLeadSession } from './roleChats';

/** What a project's Manager is doing. `busy`: it has nothing to do until some of its tasks get further. */
export type ManagerState =
  | { kind: 'working'; since: Ms }
  | { kind: 'paused'; reason: string }
  | { kind: 'waiting'; reasons: WaitReason[] }
  | { kind: 'busy'; going: Going }
  | { kind: 'idle' }
  | { kind: 'none' };

export const managerState = ({ projects, ...views }: GoingViews & Pick<OverviewData, 'projects'>, projectId: Id): ManagerState => {
  const { sessions, tasks } = views;
  const project = projects.find(row => row.id === projectId);
  const manager = sessions.find(session => isLeadSession(session, projectId));
  if (manager?.runningTurn) return { kind: 'working', since: manager.runningTurn.startedAt };
  if (project && project.leadPausedReason !== null) return { kind: 'paused', reason: project.leadPausedReason };
  if (project && project.leadWait.length > 0) return { kind: 'waiting', reasons: project.leadWait };
  // What reports to the owner goes on in the project too, but the Manager doesn't wait for it.
  const going = goingOn({ ...views, sessions: [], tasks: tasks.filter(task => !task.reportsToOwner) }, projectId);
  if (!isStill(going)) return { kind: 'busy', going };
  return { kind: manager ? 'idle' : 'none' };
};

/** How many things in a project only the owner can move on. A pause of the owner's own is no surprise and doesn't count. */
export const needsCount = (overview: OverviewData, projectId: Id): number =>
  attentionList(overview, null).filter(
    item => item.projectId === projectId && !(item.kind === 'hold' && (item.hold.kind === 'owner_paused' || item.hold.kind === 'owner_testing')),
  ).length;
