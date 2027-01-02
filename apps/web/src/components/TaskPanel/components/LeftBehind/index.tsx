import { APP_NAME, THIS_COMPUTER, type Sha, type TaskView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useEnvironment } from 'hooks/useEnvironment';
import { useMachineName } from 'hooks/useMachines';
import { useContinueHere } from 'hooks/useContinueHere';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { shortSha } from 'utils/shortSha';
import cssClasses from './LeftBehind.scss';

/**
 * Why a task with work of a helper that is gone waits, and the owner's way to go on with it on this computer. That runs
 * code which nobody has approved, so it counts only for the commit on screen and asks first.
 */
export function LeftBehind({ task, shownSha, isOutdated, onLook, onStale }: LeftBehind.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const nameOf = useMachineName();
  const { busy, continueHere } = useContinueHere();
  const [isAsking, setIsAsking] = React.useState(false);
  const makers = task.makers ?? [];
  const names = makers.length === 0 ? nameOf(task.wait.find(({ code }) => code === 'machine_lost')?.machineId) : makers.map(nameOf).join(', ');
  // It doesn't go on with any other one then.
  const chosen = task.runsOn === THIS_COMPUTER ? undefined : task.runsOn;
  const look = () => {
    setIsAsking(false);
    onLook();
  };

  return (
    <section className={cssClasses.left} aria-label={t('linked.task.left.title', { names })}>
      <p className={cssClasses.title}>{t('linked.task.left.title', { names })}</p>
      <p>{t('linked.task.left.why')}</p>
      <p>{chosen === undefined ? t('linked.task.left.next', { names }) : t('linked.task.left.next_chosen', { name: nameOf(chosen) })}</p>
      {isLocal === false && <p>{t('mainComputer.only_pc', { app: APP_NAME })}</p>}
      <div className={cssClasses.actions}>
        <Button onClick={look}>{t('linked.task.left.look')}</Button>
        {isLocal && (
          <Button kind="decision" disabled={shownSha === null || isOutdated} onClick={() => setIsAsking(true)}>
            {t('linked.task.left.action')}
          </Button>
        )}
      </div>
      <Dialog
        open={isAsking}
        title={t('linked.task.left.question')}
        onClose={() => setIsAsking(false)}
        actions={
          <>
            <Button onClick={() => setIsAsking(false)}>{t('linked.cancel')}</Button>
            <Button
              kind="danger"
              loading={busy}
              disabled={shownSha === null || isOutdated}
              onClick={async () => {
                const outcome = await continueHere(task.id, shownSha!);
                if (outcome === 'failed') return;
                setIsAsking(false);
                if (outcome === 'stale') onStale();
              }}
            >
              {t('linked.task.left.action')}
            </Button>
          </>
        }
      >
        <p>{t('linked.task.left.risk', { names })}</p>
        {shownSha !== null && <p>{t('linked.task.left.commit', { sha: shortSha(shownSha) })}</p>}
      </Dialog>
    </section>
  );
}

export namespace LeftBehind {
  export interface Props {
    task: TaskView;
    /** The commit whose changes are on screen: going on counts for this one only. */
    shownSha: Sha | null;
    /** The task has a newer commit than that. */
    isOutdated: boolean;
    /** To the changes. */
    onLook: () => void;
    /** Nothing was started, because the daemon knows a newer commit. */
    onStale: () => void;
  }
}
