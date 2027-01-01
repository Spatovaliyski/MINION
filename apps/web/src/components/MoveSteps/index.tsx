import { canCancelHandover, DIRECT_ROLE, type HandoverState, type HandoverView, type Id } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { WaitingCopy } from 'components/WaitingCopy';
import { useEnvironment } from 'hooks/useEnvironment';
import { useOverview } from 'hooks/useLive';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { useMainComputer } from 'hooks/useMainComputer';
import { useSessionControls } from 'hooks/useSessionControls';
import { Circle, CircleCheck, CircleDot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatTime } from 'utils/dateFormat';
import { waitReason } from 'utils/mainNeed';
import { formatBytes } from 'utils/quantity';
import { runningWork, type RunningWork } from 'utils/runningWork';
import cssClasses from './MoveSteps.scss';

/** What the owner sees of the states: two that differ only for the computers are one step. */
const STEPS = ['proposed', 'draining', 'copying', 'released'] as const;
const STEP_OF: Record<HandoverState, number> = { proposed: 0, accepted: 1, draining: 1, copying: 2, prepared: 2, released: 3, done: 4, cancelled: -1 };
/** Where the other computer's part is told in other words. */
const IN_OWN_WORDS: ReadonlySet<HandoverState> = new Set(['proposed', 'accepted', 'released']);

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

function Work({ work }: { work: readonly RunningWork[] }) {
  const { t } = useTranslation();
  const nameOf = useMachineName();
  const { busy, interrupt } = useSessionControls();
  return (
    <ul className={cssClasses.work}>
      {work.map(({ key, title, role, isLead, sessionId, machineId }) => {
        const name = title ?? (isLead ? t('session.lead') : role === DIRECT_ROLE ? t('sidebar.direct') : role);
        return (
          <li key={key}>
            <span>{machineId === undefined ? name : t('mainComputer.move.on', { title: name, name: nameOf(machineId) })}</span>
            {sessionId !== null && (
              <Button size="sm" disabled={busy} aria-label={t('mainComputer.move.pause_name', { title: name })} onClick={() => void interrupt(sessionId)}>
                {t('mainComputer.move.pause')}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What keeps the project from going over, each with a way to pause it. What is out on helpers can get lost, so it is apart. */
function RunningWorkList({ projectId, waitsFor }: { projectId: Id; waitsFor: HandoverView['waitsFor'] }) {
  const { t } = useTranslation();
  const overview = useOverview();
  const work = overview ? runningWork(overview, projectId, waitsFor) : [];
  const here = work.filter(({ machineId }) => machineId === undefined);
  const there = work.filter(({ machineId }) => machineId !== undefined);
  return (
    <>
      {here.length > 0 && (
        <div>
          <p>{t('mainComputer.move.here')}</p>
          <Work work={here} />
        </div>
      )}
      {there.length > 0 && (
        <div>
          <p>{t('mainComputer.move.there')}</p>
          <Work work={there} />
        </div>
      )}
    </>
  );
}

/** A project on its way to another computer or here: how far it is, what it waits for, and how to stop it while that is possible. */
export function MoveSteps({ handover }: MoveSteps.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const nameOf = useMachineName();
  const { busy, stop } = useMainComputer();
  const { id, projectId, direction, state, progress, waitsFor, expiresAt } = handover;
  const name = nameOf(handover.machineId);
  const at = STEP_OF[state];
  const isOut = direction === 'out';
  const now = `mainComputer.move.now.${state}${!isOut && IN_OWN_WORDS.has(state) ? '_in' : ''}`;
  const machine = useMachines().machines.find(({ id }) => id === handover.machineId);
  // Nobody there can answer, so it can't be stopped either.
  const isStuck = waitReason(handover, machine) !== null;
  const isEnding = isOut && (state === 'accepted' || state === 'draining');

  return (
    <div className={cssClasses.move} role="group" aria-label={t(isOut ? 'mainComputer.move.to' : 'mainComputer.move.from', { name })}>
      <ol className={cssClasses.steps} aria-label={t('mainComputer.move.steps')}>
        {STEPS.map((step, index) => {
          const isDone = index < at;
          const isCurrent = index === at;
          const Icon = isDone ? CircleCheck : isCurrent ? CircleDot : Circle;
          return (
            <li key={step} className={classnames(isDone && cssClasses.done, isCurrent && cssClasses.current)} aria-current={isCurrent ? 'step' : undefined}>
              <Icon {...ICON} />
              <span>
                {t(`mainComputer.move.step.${step}.${direction}`, { name })}
                {isDone && <span className={cssClasses.hidden}> ({t('mainComputer.move.done')})</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <div className={cssClasses.now}>
        {/* Always there, so that a screen reader notices what changes in it. */}
        <p role="status">{isStuck ? t('mainComputer.waiting.text', { project: handover.projectName, name }) : t(now, { name, time: expiresAt === null ? '' : formatTime(expiresAt) })}</p>
        {state === 'copying' && progress && (
          <div className={cssClasses.progress}>
            <progress className={cssClasses.bar} aria-label={t('mainComputer.move.progress')} max={progress.total ?? 1} value={progress.total === null ? undefined : Math.min(progress.bytes, progress.total)} />
            <span>
              {progress.total === null
                ? t('mainComputer.move.bytes_only', { done: formatBytes(progress.bytes) })
                : t('mainComputer.move.bytes', { done: formatBytes(progress.bytes), total: formatBytes(progress.total) })}
            </span>
          </div>
        )}
        {isEnding && <RunningWorkList projectId={projectId} waitsFor={waitsFor} />}
        {isStuck ? null : canCancelHandover(state) ? (
          <div className={cssClasses.stop}>
            <p className={cssClasses.hint}>{t(isOut ? 'mainComputer.move.stop_hint_here' : 'mainComputer.move.stop_hint', { name })}</p>
            {isLocal && (
              <Button size="sm" loading={busy} onClick={() => void stop(id)}>
                {t('mainComputer.move.stop')}
              </Button>
            )}
          </div>
        ) : (
          state === 'released' && <p className={cssClasses.hint}>{t('mainComputer.move.too_late')}</p>
        )}
      </div>
      {/* Also while nothing is stuck, so that an open question can say that the other computer is back. */}
      {!isOut && <WaitingCopy handover={handover} />}
    </div>
  );
}

export namespace MoveSteps {
  export interface Props {
    /** One that still goes on. */
    handover: HandoverView;
  }
}
