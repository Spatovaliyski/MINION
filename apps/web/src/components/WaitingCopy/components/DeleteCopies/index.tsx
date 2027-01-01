import type { Id } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { isWaitingHere } from 'utils/mainNeed';
import cssClasses from '../shared.scss';

/** Deletes every project of a computer that waits here for its word, and unlinks it. Each can be the last copy, so the owner says that they know. */
export function DeleteCopies({ machineId, open, onClose }: DeleteCopies.Props) {
  const { t } = useTranslation();
  const { busy, deleteWaiting } = useMainComputer();
  const { machines, handovers } = useMachines();
  const name = useMachineName()(machineId);
  const [knows, setKnows] = React.useState(false);
  const copies = handovers.filter(handover => handover.machineId === machineId && isWaitingHere(handover));
  const state = machines.find(({ id }) => id === machineId)?.state;
  // Once it is back it hands the project over, and may have given it up already.
  const isBack = state === 'connected';
  const close = () => {
    setKnows(false);
    onClose();
  };

  return (
    <Dialog
      open={open}
      title={t('mainComputer.waiting.delete_title', { projects: copies.map(({ projectName }) => projectName).join(', ') })}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t('mainComputer.cancel')}</Button>
          <Button
            kind="danger"
            loading={busy}
            disabled={!knows || isBack || copies.length === 0}
            onClick={async () => {
              if (await deleteWaiting(machineId)) close();
            }}
          >
            {t('mainComputer.waiting.delete')}
          </Button>
        </>
      }
    >
      <div className={cssClasses.content}>
        <div role="status">{!busy && (isBack || copies.length === 0) && <p className={cssClasses.warning}>{t(`mainComputer.take.${copies.length === 0 ? 'moved_on' : 'back'}`, { name })}</p>}</div>
        <p className={cssClasses.warning}>{t('mainComputer.waiting.delete_warning', { name })}</p>
        {state !== 'unlinked' && state !== 'key_copied' && <p>{t('mainComputer.waiting.delete_unlinks', { name })}</p>}
        <label className={cssClasses.confirm}>
          <input type="checkbox" checked={knows} onChange={event => setKnows(event.target.checked)} />
          <span>{t('mainComputer.waiting.delete_confirm')}</span>
        </label>
      </div>
    </Dialog>
  );
}

export namespace DeleteCopies {
  export interface Props {
    machineId: Id;
    open: boolean;
    onClose: () => void;
  }
}
