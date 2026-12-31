import type { PushChoice, PushView, TaskView } from '@orc/contracts';
import type { Line } from './taskLine';

/** What a press on "Push" permits: the commits on screen and this place, and nothing that comes later. Null: there is nowhere to push to. */
export const choiceOf = ({ headSha, remote, list }: PushView): PushChoice | null => (headSha === null || remote === null ? null : { headSha, fromSha: list.fromSha, remote });

/** Where the work of a merged task is. Null for other tasks, and while nobody knows. */
export const placeLine = ({ id, state }: Pick<TaskView, 'id' | 'state'>, push: PushView | null): Line | null => {
  if (state !== 'merged' || push === null) return null;
  if (push.remote === null) return { key: 'push.place.here' };
  return { key: push.taskIds.includes(id) ? 'push.place.waits' : 'push.place.pushed', values: { name: push.remote.name } };
};
