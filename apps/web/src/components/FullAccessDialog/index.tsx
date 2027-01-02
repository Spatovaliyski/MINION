import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useTranslation } from 'react-i18next';

/** What the owner has to know before agents run commands without asking. `withMerges`: their work is merged by itself from then on too. */
export function FullAccessDialog({ open, busy, withMerges = false, onClose, onConfirm }: FullAccessDialog.Props) {
  const { t } = useTranslation();

  return (
    <Dialog
      open={open}
      title={t(withMerges ? 'approvals.autonomy.confirm.title' : 'approvals.confirm.title')}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('approvals.confirm.cancel')}</Button>
          <Button
            kind="danger"
            loading={busy}
            onClick={async () => {
              if (await onConfirm()) onClose();
            }}
          >
            {t('approvals.confirm.action')}
          </Button>
        </>
      }
    >
      {withMerges && <p>{t('approvals.autonomy.confirm.merges')}</p>}
      <p>{t('approvals.confirm.warning')}</p>
      <p>{t('approvals.confirm.check')}</p>
      <p>{t('approvals.confirm.manager')}</p>
      <p>{t('approvals.confirm.limits')}</p>
    </Dialog>
  );
}

export namespace FullAccessDialog {
  export interface Props {
    open: boolean;
    busy: boolean;
    withMerges?: boolean;
    onClose: () => void;
    /** Resolves false when it failed. Then the dialog stays. */
    onConfirm: () => Promise<boolean>;
  }
}
