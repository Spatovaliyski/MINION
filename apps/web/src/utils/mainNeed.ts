import type { HandoverView, Id, Ms, ProjectView } from '@orc/contracts';

/** What the owner has to decide on this computer about who is the main one of a project. */
export type MainNeed = { key: string; projectId: Id; name: string; at: Ms } & (
  /** Another computer wants to give a project to this one. */
  | { kind: 'proposal'; handover: HandoverView }
  /** It is here, and nothing of it runs before the owner has looked at what came along. */
  | { kind: 'arrived'; handover: HandoverView }
  /** Two computers claim the project, and both rest. */
  | { kind: 'conflict'; project: ProjectView }
);

/** Any number of projects can move at the same time, also to different computers. */
export const mainNeeds = (projects: readonly ProjectView[], handovers: readonly HandoverView[]): MainNeed[] => [
  ...handovers.flatMap((handover): MainNeed[] => {
    const { id, projectId, projectName: name, direction, state, needsConfirmation, updatedAt: at } = handover;
    if (direction !== 'in') return [];
    if (state === 'proposed') return [{ key: `proposal:${id}`, projectId, name, at, kind: 'proposal', handover }];
    return needsConfirmation ? [{ key: `arrived:${id}`, projectId, name, at, kind: 'arrived', handover }] : [];
  }),
  ...projects
    .filter(({ main }) => main?.state === 'conflict')
    .map(project => ({ key: `conflict:${project.id}`, projectId: project.id, name: project.name, at: 0, kind: 'conflict' as const, project })),
];

/** On its way, from the moment the other computer has agreed. */
export const isMoving = ({ state }: Pick<HandoverView, 'state'>): boolean => state !== 'proposed' && state !== 'done' && state !== 'cancelled';
/** This computer has given the project up, and the other one has not said yet that it took it. That can't be undone. */
export const isGivenUp = ({ state, direction }: Pick<HandoverView, 'state' | 'direction'>): boolean => state === 'released' && direction === 'out';
/** It can still change. */
export const isGoingOn = ({ state }: Pick<HandoverView, 'state'>): boolean => state !== 'done' && state !== 'cancelled';
