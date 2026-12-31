import type { AccountView, SandboxMode } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AccountsService } from 'services/Accounts';
import cssClasses from './SandboxDialog.scss';

const MODES: readonly SandboxMode[] = ['elevated', 'unelevated'];

/** Codex on Windows: the owner picks how its commands are kept inside the project. */
export function SandboxDialog({ account, onClose }: SandboxDialog.Props) {
  const { t } = useTranslation();
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();
  const [mode, setMode] = React.useState<SandboxMode>('elevated');
  const name = React.useId();

  const setUp = async () => {
    if (await run(() => service.setUpSandbox(account.id, mode))) onClose();
  };

  return (
    <Dialog
      open
      title={t('accounts.sandbox.title', { alias: account.alias })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('accounts.cancel')}</Button>
          <Button kind="primary" loading={busy} onClick={() => void setUp()}>
            {t('accounts.sandbox.set_up')}
          </Button>
        </>
      }
    >
      <fieldset className={cssClasses.modes} disabled={busy}>
        <legend className={cssClasses.legend}>{t('accounts.sandbox.choose')}</legend>
        {MODES.map(value => (
          <label key={value} className={cssClasses.mode}>
            <input type="radio" name={name} value={value} checked={mode === value} onChange={() => setMode(value)} />
            <span>
              <strong>{t(`accounts.sandbox.mode.${value}.name`)}</strong>
              <span className={cssClasses.explanation}>{t(`accounts.sandbox.mode.${value}.explanation`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {busy && <p role="status">{t(mode === 'elevated' ? 'accounts.sandbox.waiting_admin' : 'accounts.sandbox.waiting')}</p>}
    </Dialog>
  );
}

export namespace SandboxDialog {
  export interface Props {
    account: AccountView;
    onClose: () => void;
  }
}
