import type { AccountView, AuthKind, Id, ProviderId } from '@orc/contracts';
import { ApiKeyForm } from 'components/ApiKeyForm';
import { SignIn } from 'components/SignIn';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { TextField } from 'components/ui/TextField';
import { useAction } from 'hooks/useAction';
import { useAddedAccount } from 'hooks/useAddedAccount';
import { useOverview } from 'hooks/useLive';
import { useSetup } from 'hooks/useSetup';
import { useSignIn } from 'hooks/useSignIn';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AccountsService } from 'services/Accounts';
import { paths } from 'utils/paths';
import cssClasses from './AddAccount.scss';

const PROVIDERS: readonly ProviderId[] = ['claude', 'codex'];
const AUTH_KINDS: readonly AuthKind[] = ['subscription', 'api_key'];

function Gone({ account, duplicateOf, onRestart, onClose }: { account: AccountView; duplicateOf: Id | null; onRestart: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const other = useOverview()?.accounts.find(row => row.id === duplicateOf)?.alias ?? t('accounts.sign_in.another');
  return (
    <Dialog
      open
      title={t('accounts.add.title_for', { alias: account.alias })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button kind="primary" onClick={onRestart}>
            {t('accounts.add.restart')}
          </Button>
        </>
      }
    >
      <p className={cssClasses.warning} role="alert">
        {duplicateOf === null ? t('accounts.add.gone') : t('accounts.sign_in.duplicate', { alias: other })}
      </p>
    </Dialog>
  );
}

interface CredentialProps {
  account: AccountView;
  /** It was in the app and isn't any more. */
  isGone: boolean;
  onRestart: () => void;
  onClose: () => void;
}

/** What the new account needs after it was created: a key or the provider's sign-in. */
function Credential({ account, isGone, onRestart, onClose }: CredentialProps) {
  const { t } = useTranslation();
  const signIn = useSignIn(account);
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();

  const close = () => {
    // Left open, it would block the provider's next sign-in without anything to show for it.
    if (signIn.phase === 'waiting') void signIn.cancel();
    onClose();
  };

  // The daemon removes a new entry by itself when its login belongs to another account.
  if (isGone) return <Gone account={account} duplicateOf={signIn.duplicateOf} onRestart={onRestart} onClose={onClose} />;

  return (
    <Dialog open title={t('accounts.add.title_for', { alias: account.alias })} onClose={close}>
      <div className={cssClasses.step}>
        {account.auth === 'api_key' ? (
          <ApiKeyForm account={account} onDone={onClose} />
        ) : (
          <SignIn account={account} signIn={signIn} onDone={onClose} />
        )}
        {signIn.phase === 'duplicate' && (
          <Button
            kind="danger"
            size="sm"
            loading={busy}
            onClick={async () => {
              if (await run(() => service.remove(account.id))) onClose();
            }}
          >
            {t('accounts.add.discard')}
          </Button>
        )}
      </div>
    </Dialog>
  );
}

/** Provider, kind and name. Creating the account is the point of no typing twice: sign-in follows. */
function Details({ onClose, onAdded }: { onClose: () => void; onAdded: (account: AccountView) => void }) {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts ?? [];
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();
  const [provider, setProvider] = React.useState<ProviderId>('claude');
  const [auth, setAuth] = React.useState<AuthKind>('subscription');
  const [alias, setAlias] = React.useState('');
  const formId = React.useId();
  const { setup } = useSetup();
  // Simulated agents need no program.
  const lacksProgram = setup !== null && !setup.demo && setup.programs.some(program => program.name === provider && program.status !== 'ok');
  const isSecond = auth === 'subscription' && accounts.some(account => account.provider === provider && account.auth === 'subscription');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const added = await run(() => service.add(provider, auth, alias.trim()));
    if (added) onAdded(added.value);
  };

  return (
    <Dialog
      open
      title={t('accounts.add.title')}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('accounts.cancel')}</Button>
          <Button type="submit" form={formId} kind="primary" loading={busy} disabled={alias.trim() === '' || lacksProgram}>
            {t('accounts.add.next')}
          </Button>
        </>
      }
    >
      <form id={formId} className={cssClasses.step} onSubmit={event => void submit(event)}>
        {isSecond && (
          <p className={cssClasses.warning} role="alert">
            {t('accounts.second', { provider: t(`rail.provider.${provider}`) })}
          </p>
        )}
        {lacksProgram && (
          <p className={cssClasses.warning} role="alert">
            {t('accounts.add.no_program', { name: t(`setup.program.${provider}`) })} <Link to={paths.agents}>{t('setup.open_agents')}</Link>
          </p>
        )}
        <SegmentedControl
          label={t('accounts.add.provider')}
          options={PROVIDERS.map(value => ({ value, label: t(`rail.provider.${value}`) }))}
          value={provider}
          onChange={setProvider}
        />
        <SegmentedControl
          label={t('accounts.add.kind')}
          options={AUTH_KINDS.map(value => ({ value, label: t(`accounts.kind.${value}`) }))}
          value={auth}
          onChange={setAuth}
        />
        <TextField
          label={t('accounts.add.name')}
          hint={t('accounts.add.name_hint')}
          maxLength={60}
          autoComplete="off"
          value={alias}
          onChange={event => setAlias(event.target.value)}
        />
        <p className={cssClasses.hint}>{t('accounts.add.own_folder')}</p>
      </form>
    </Dialog>
  );
}

function Flow({ onClose }: { onClose: () => void }) {
  const { account, isGone, setAdded, restart } = useAddedAccount();
  if (!account) return <Details onClose={onClose} onAdded={setAdded} />;
  return <Credential account={account} isGone={isGone} onRestart={restart} onClose={onClose} />;
}

/** Adds an account and signs it in. Mounted only while open, so each time starts clean. */
export function AddAccount({ open, onClose }: AddAccount.Props) {
  return open ? <Flow onClose={onClose} /> : null;
}

export namespace AddAccount {
  export interface Props {
    open: boolean;
    onClose: () => void;
  }
}
