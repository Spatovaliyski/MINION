import type { AccountView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { TextField } from 'components/ui/TextField';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AccountsService } from 'services/Accounts';
import cssClasses from './ApiKeyForm.scss';

/** The shortest key the daemon accepts. */
const MIN_KEY_LENGTH = 8;

/**
 * Hands an API key to the PC. The key stays in the input until it is sent: never in state,
 * storage or a message, and the field is emptied right away.
 */
export function ApiKeyForm({ account, outside, onDone }: ApiKeyForm.Props) {
  const { t } = useTranslation();
  const input = React.useRef<HTMLInputElement>(null);
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();
  const [problem, setProblem] = React.useState<'short' | 'refused' | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const field = input.current!;
    if (field.value.trim().length < MIN_KEY_LENGTH) return setProblem('short');
    setProblem(null);
    outside?.onBusy(true);
    const sent = run(() => service.setApiKey(account.id, field.value.trim()));
    field.value = '';
    const answer = await sent;
    outside?.onBusy(false);
    if (answer !== null) onDone();
    else setProblem('refused');
  };

  return (
    <form id={outside?.formId} className={cssClasses.form} onSubmit={event => void submit(event)}>
      <TextField
        ref={input}
        type="password"
        label={t('accounts.key.label')}
        hint={t('accounts.key.hint')}
        error={problem ? t(`accounts.key.${problem}`) : undefined}
        autoComplete="off"
        data-autofocus
      />
      {!outside && (
        <Button type="submit" kind="primary" loading={busy}>
          {t('accounts.key.save')}
        </Button>
      )}
    </form>
  );
}

export namespace ApiKeyForm {
  export interface Props {
    account: AccountView;
    /** The button that sends the key is the caller's, outside the form: it takes `formId` and shows `onBusy`. */
    outside?: { formId: string; onBusy: (isBusy: boolean) => void };
    onDone: () => void;
  }
}
