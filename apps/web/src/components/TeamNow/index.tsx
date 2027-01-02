import { Elapsed } from 'components/Elapsed';
import { TaskState } from 'components/TaskState';
import { useTranslation } from 'react-i18next';
import { goingOn, goingStatus, goingText, isStill } from 'utils/going';
import type { ProjectData } from 'utils/liveViews';
import type { Plan } from 'utils/plan';
import { isLeadSession } from 'utils/roleChats';
import cssClasses from './TeamNow.scss';

/** What goes on in a project in one line, and for how long. Nothing when there is nothing to say but that the owner is needed. */
export function TeamNow({ data, plan, isAway }: TeamNow.Props) {
  const { t } = useTranslation();
  const going = goingOn(data, data.project.id);

  const now = () => {
    if (isAway) return <TaskState status="waiting" label={t('plan.away')} className={cssClasses.what} />;
    if (!isStill(going)) return <TaskState status={goingStatus(going)} label={goingText(going, t)} isMoving className={cssClasses.what} />;
    if (plan.waiting > 0) {
      const isManagerAtWork = data.sessions.some(session => isLeadSession(session, data.project.id) && session.runningTurn !== null);
      const needsOwner = plan.steps.some(({ status }) => status === 'needs_you' || status === 'failed');
      return needsOwner ? null : <TaskState status="waiting" label={t(isManagerAtWork ? 'plan.next' : 'plan.waiting', { count: plan.waiting })} className={cssClasses.what} />;
    }
    return plan.total > 0 && plan.done === plan.total ? <TaskState status="done" label={t('plan.finished', { count: plan.total })} className={cssClasses.what} /> : null;
  };

  return (
    <span className={cssClasses.now}>
      {/* The clock is outside: a screen reader would read out every second. */}
      <span role="status">{now()}</span>
      {going.since !== null && !isAway && <Elapsed since={going.since} label={t('plan.since')} />}
    </span>
  );
}

export namespace TeamNow {
  export interface Props {
    data: ProjectData;
    plan: Plan;
    /** The PC can't be reached, so nobody knows whether anything still goes on. */
    isAway: boolean;
  }
}
