import type { HandoverView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { TextField } from 'components/ui/TextField';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { isWaitingHere, waitReason } from 'utils/mainNeed';
import cssClasses from '../shared.scss';

/**
 * Takes a project over without the word of its old main computer. The owner types its name and confirms that the old one never runs
 * again, because otherwise both would work on the project. It stays open when that one comes back, and says so.
 */
export function TakeOver({ handover, open, onClose }: TakeOver.Props) {
  const { t } = useTranslation();
  const { busy, take } = useMainComputer();
  const { machines } = useMachines();
  const name = useMachineName()(handover.machineId);
  const [typed, setTyped] = React.useState('');
  const [isGone, setIsGone] = React.useState(false);
  const formId = React.useId();
  const project = handover.projectName;
  const reason = waitReason(
    handover,
    machines.find(({ id }) => id === handover.machineId),
  );
  const canTake = reason === 'offline' || reason === 'unlinked';
  const isReady = canTake && isGone && typed.trim() === project.trim();
  const close = () => {
    setTyped('');
    setIsGone(false);
    onClose();
  };

  return (
    <Dialog
      open={open}
      title={t('mainComputer.take.title', { project, name })}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t('mainComputer.cancel')}</Button>
          <Button type="submit" form={formId} kind="danger" loading={busy} disabled={!isReady}>
            {t('mainComputer.take.submit')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={cssClasses.content}
        noValidate
        onSubmit={async event => {
          event.preventDefault();
          if (isReady && (await take(handover.id, typed.trim()))) close();
        }}
      >
        {/* Always there, so that a screen reader notices when the other computer comes back. Not while the answer is on its way. */}
        <div role="status">{!canTake && !busy && <p className={cssClasses.warning}>{t(`mainComputer.take.${!isWaitingHere(handover) ? 'moved_on' : reason === 'update' ? 'update' : 'back'}`, { name })}</p>}</div>
        <p className={cssClasses.warning}>{t('mainComputer.take.only', { name })}</p>
        <p>{t('mainComputer.take.until')}</p>
        <p>{t('mainComputer.take.after', { name })}</p>
        <TextField
          label={t('mainComputer.recover.name')}
          hint={t('mainComputer.recover.name_hint', { project })}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={event => setTyped(event.target.value)}
        />
        <label className={cssClasses.confirm}>
          <input type="checkbox" checked={isGone} onChange={event => setIsGone(event.target.checked)} />
          <span>{t('mainComputer.take.never', { name })}</span>
        </label>
      </form>
    </Dialog>
  );
}

export namespace TakeOver {
  export interface Props {
    handover: HandoverView;
    open: boolean;
    onClose: () => void;
  }
}
