import { APP_NAME, type HandoverView } from '@orc/contracts';
import { useEnvironment } from 'hooks/useEnvironment';
import { useMachineName, useMachines } from 'hooks/useMachines';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { waitReason } from 'utils/mainNeed';
import { Choice } from './components/Choice';
import { DeleteCopies } from './components/DeleteCopies';
import { TakeOver } from './components/TakeOver';
import cssClasses from './WaitingCopy.scss';

/**
 * What the owner can do about a project that is here complete while its old main computer is away: wait for it, or take the project
 * over. Deleting the copy is offered here only for a computer that is no longer linked. Otherwise unlinking leads there.
 */
export function WaitingCopy({ handover }: WaitingCopy.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const { machines } = useMachines();
  const { machineId, projectName: project } = handover;
  const name = useMachineName()(machineId);
  const [asked, setAsked] = React.useState<'take' | 'delete' | null>(null);
  const reason = waitReason(
    handover,
    machines.find(({ id }) => id === machineId),
  );
  const close = () => setAsked(null);

  return (
    <>
      {reason && (
        <div className={cssClasses.ways}>
          <p>{t(`mainComputer.waiting.${reason}`, { name })}</p>
          {isLocal && reason !== 'update' && (
            <Choice hint={t('mainComputer.waiting.lost', { name })} label={t('mainComputer.waiting.take_name', { project })} action={t('mainComputer.waiting.take')} onClick={() => setAsked('take')} />
          )}
          {isLocal && reason === 'unlinked' && <Choice isDanger hint={t('mainComputer.waiting.delete_hint')} action={t('mainComputer.waiting.delete')} onClick={() => setAsked('delete')} />}
          {isLocal === false && <p className={cssClasses.note}>{t('mainComputer.only_pc', { app: APP_NAME })}</p>}
        </div>
      )}
      <TakeOver handover={handover} open={asked === 'take'} onClose={close} />
      <DeleteCopies machineId={machineId} open={asked === 'delete'} onClose={close} />
    </>
  );
}

export namespace WaitingCopy {
  export interface Props {
    /** One that comes here. Nothing is shown unless it waits for a computer that is away. */
    handover: HandoverView;
  }
}
