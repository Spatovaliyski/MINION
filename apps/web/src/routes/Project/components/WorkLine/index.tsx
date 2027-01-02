import { TaskState } from 'components/TaskState';
import { TeamNow } from 'components/TeamNow';
import { useSidePanel } from 'hooks/useSidePanel';
import { useNow } from 'hooks/useNow';
import { PanelRightOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { goingOn, isStill } from 'utils/going';
import type { ProjectData } from 'utils/liveViews';
import { planOf } from 'utils/plan';
import type { TodoProgress } from 'utils/todoProgress';
import cssClasses from './WorkLine.scss';

const TICK_MS = 10_000;

/**
 * One line above the message box about the work that the side panel has in full, and the way there. Nothing
 * while the panel shows it, so that the conversation has the room.
 */
export function WorkLine({ data, isManagers, hasTask, todo, isAway }: WorkLine.Props) {
  const { t } = useTranslation();
  const panel = useSidePanel();
  const now = useNow(TICK_MS);
  const place = hasTask ? 'task' : 'agents';
  if (!panel || panel.shown === place) return null;

  const plan = isManagers ? planOf(data, now) : null;
  // While everything stands still for the owner, the card about that says it already.
  const needsOwner = plan?.steps.some(({ status }) => status === 'needs_you' || status === 'failed') ?? false;
  const isTeam = plan !== null && (!isStill(goingOn(data, data.project.id)) || (plan.total > 0 && !needsOwner));
  if (!isTeam && !todo) return null;
  const count = isTeam ? t('plan.done_short', { done: plan.done, total: plan.total }) : t('plan.done_short', { done: todo!.done, total: todo!.total });

  return (
    <button type="button" className={cssClasses.line} title={t(isTeam ? 'plan.show' : 'todo.show')} onClick={() => panel.open(place)}>
      <span className={cssClasses.what}>{isTeam ? <TeamNow data={data} plan={plan} isAway={isAway} /> : <TaskState status="working" label={todo!.current?.text ?? t('todo.title')} isStill={!todo!.current} />}</span>
      {(!isTeam || plan.total > 0) && <span className={cssClasses.count}>{count}</span>}
      <PanelRightOpen size={14} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

export namespace WorkLine {
  export interface Props {
    data: ProjectData;
    /** The Manager's chat, which is about the whole team. Any other one is about its own agent. */
    isManagers: boolean;
    /** The chat of a worker, whose steps are with its task. */
    hasTask: boolean;
    /** The steps of the agent of this chat. */
    todo: TodoProgress | null;
    isAway: boolean;
  }
}
