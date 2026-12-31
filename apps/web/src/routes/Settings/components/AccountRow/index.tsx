import type { AccountView, Ms } from '@orc/contracts';
import { AccountUsage } from 'components/AccountUsage';
import { ApiKeyForm } from 'components/ApiKeyForm';
import { ProviderTile } from 'components/ProviderTile';
import { SignIn } from 'components/SignIn';
import { Row } from 'components/Row';
import { StatusMark } from 'components/StatusMark';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Menu } from 'components/ui/Menu';
import { Select } from 'components/ui/Select';
import { TextField } from 'components/ui/TextField';
import { useAction } from 'hooks/useAction';
import { useSignIn } from 'hooks/useSignIn';
import { LogIn, Pencil, Trash2 } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AccountsService } from 'services/Accounts';
import { accountStatus } from 'utils/accounts';
import { formatReset } from 'utils/resetTime';
import { SandboxDialog } from '../SandboxDialog';
import cssClasses from './AccountRow.scss';

/** As many as `updateAccount` accepts. */
const MAX_WORKERS = 8;

const ICON = { size: 16, strokeWidth: 1.75 } as const;

/** Where a line below says more, the status stays short. */
const SHORT_STATUS: Record<string, string> = {
  'rail.status.expired': 'accounts.short.expired',
  'rail.status.needs_setup': 'accounts.short.needs_setup',
  'rail.status.blocked': 'accounts.short.blocked',
};

type Open = 'rename' | 'remove' | 'sign_in' | 'sandbox' | null;

type Save = (change: AccountsService.Change) => Promise<boolean>;

function RenameDialog({ account, save, saving, onClose }: { account: AccountView; save: Save; saving: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [alias, setAlias] = React.useState(account.alias);
  const formId = React.useId();

  return (
    <Dialog
      open
      title={t('accounts.rename')}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('accounts.cancel')}</Button>
          <Button type="submit" form={formId} kind="primary" loading={saving} disabled={alias.trim() === ''}>
            {t('accounts.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={async event => {
          event.preventDefault();
          if (await save({ alias: alias.trim() })) onClose();
        }}
      >
        <TextField label={t('accounts.add.name')} maxLength={60} value={alias} data-autofocus onChange={event => setAlias(event.target.value)} />
      </form>
    </Dialog>
  );
}

/** Signing in again, or replacing the key. */
function CredentialDialog({ account, signIn, onClose }: { account: AccountView; signIn: ReturnType<typeof useSignIn>; onClose: () => void }) {
  const { t } = useTranslation();
  const close = () => {
    if (signIn.phase === 'waiting') void signIn.cancel();
    else signIn.reset();
    onClose();
  };
  return (
    <Dialog open title={t(account.auth === 'api_key' ? 'accounts.key.title' : 'accounts.sign_in.title', { alias: account.alias })} onClose={close}>
      {account.auth === 'api_key' ? <ApiKeyForm account={account} onDone={onClose} /> : <SignIn account={account} signIn={signIn} onDone={close} />}
    </Dialog>
  );
}

/** Empty means no budget. */
function Budget({ account, save, saving }: { account: AccountView; save: Save; saving: boolean }) {
  const { t } = useTranslation();
  const [text, setText] = React.useState(account.monthlyBudgetUsd?.toString() ?? '');
  const hintId = React.useId();
  const amount = text.trim() === '' ? null : Number(text);
  const isValid = amount === null || (amount > 0 && amount <= 100_000);

  return (
    <Row className={cssClasses.setting} label={t('accounts.budget.label')} hint={t('accounts.budget.hint')} hintId={hintId}>
      <form
        className={cssClasses.budget}
        onSubmit={event => {
          event.preventDefault();
          if (isValid) void save({ monthlyBudgetUsd: amount });
        }}
      >
        <TextField
          label={t('accounts.budget.label')}
          hideLabel
          error={isValid ? undefined : t('accounts.budget.invalid')}
          aria-describedby={hintId}
          inputMode="decimal"
          value={text}
          onChange={event => setText(event.target.value)}
        />
        <Button type="submit" loading={saving} disabled={!isValid || amount === account.monthlyBudgetUsd}>
          {t('accounts.save')}
        </Button>
      </form>
    </Row>
  );
}

/** One account in full, with everything that can be done with it. */
export function AccountRow({ account, now, isLocal, localNoteId }: AccountRow.Props) {
  const { t } = useTranslation();
  const [service] = React.useState(() => new AccountsService());
  const { busy: saving, run } = useAction();
  const signIn = useSignIn(account);
  const [open, setOpen] = React.useState<Open>(null);
  const workersHintId = React.useId();
  const close = () => setOpen(null);

  const status = accountStatus(account, now);
  const statusText = t(SHORT_STATUS[status.key] ?? status.key, { time: status.time && formatReset(status.time, now, t) });
  const provider = t(`rail.provider.${account.provider}`);
  const kind = account.auth === 'api_key' ? 'accounts.row.api_key' : account.plan ? 'accounts.row.plan' : 'accounts.row.subscription';
  const save: Save = async change => (await run(() => service.update(account.id, change))) !== null;
  // Says why the button is off, for a screen reader too.
  const local = { disabled: isLocal !== true, 'aria-describedby': isLocal === false ? localNoteId : undefined };
  const isSigningIn = account.status === 'signing_in';
  const isReady = account.status === 'ready';
  const signInLabel = t(account.auth === 'api_key' ? 'accounts.key.replace' : isReady ? 'accounts.sign_in.again_ready' : 'accounts.sign_in.start');

  // While all is well, signing in again is something to look for; otherwise it has its own button.
  const menu: Menu.Item[] = [
    { id: 'rename', label: t('accounts.rename'), icon: <Pencil {...ICON} />, onSelect: () => setOpen('rename') },
    ...(isReady ? [{ id: 'sign_in', label: signInLabel, icon: <LogIn {...ICON} />, disabled: isLocal !== true, onSelect: () => setOpen('sign_in') }] : []),
    {
      id: 'remove',
      label: t('accounts.remove.action'),
      icon: <Trash2 {...ICON} />,
      danger: true,
      separated: true,
      disabled: isLocal !== true,
      onSelect: () => setOpen('remove'),
    },
  ];

  return (
    <div role="listitem" className={cssClasses.account} aria-label={account.alias}>
      <div className={cssClasses.head}>
        <ProviderTile provider={account.provider} />
        <div className={cssClasses.names}>
          <h2 className={cssClasses.alias}>{account.alias}</h2>
          <p className={cssClasses.about}>
            <span>{t(kind, { provider, plan: account.plan })}</span>
            {account.identity && <span>{account.identity}</span>}
            {account.running > 0 && <span>{t('accounts.turns', { count: account.running })}</span>}
          </p>
        </div>
        <div className={cssClasses.status}>
          <StatusMark tone={status.tone} label={statusText} />
        </div>
        <div className={cssClasses.actions}>
          {isSigningIn && (
            <Button size="sm" {...local} onClick={() => void signIn.cancel()}>
              {t('accounts.sign_in.cancel')}
            </Button>
          )}
          {!isSigningIn && !isReady && (
            <Button size="sm" kind="primary" {...local} onClick={() => setOpen('sign_in')}>
              {signInLabel}
            </Button>
          )}
          <Button size="sm" kind="ghost" loading={saving} onClick={() => void save({ enabled: !account.enabled })}>
            {t(account.enabled ? 'accounts.pause' : 'accounts.resume')}
          </Button>
          <Menu label={t('accounts.row.more', { alias: account.alias })} items={menu} />
        </div>
      </div>

      {status.key === 'rail.status.expired' && <p className={cssClasses.problem}>{t(status.key)}</p>}
      {account.sandbox === 'needs_setup' && (
        <div className={cssClasses.problem}>
          <p>{t('accounts.sandbox.needed')}</p>
          {account.sandboxNote && <p>{account.sandboxNote}</p>}
          {account.provider === 'codex' && (
            <Button size="sm" {...local} onClick={() => setOpen('sandbox')}>
              {t('accounts.sandbox.set_up')}
            </Button>
          )}
        </div>
      )}
      {account.blocked.map(block => (
        <div key={block.model ?? ''} className={cssClasses.problem}>
          <p>
            {block.model ? t('accounts.blocked.model', { model: block.model }) : t('accounts.blocked.default')} {block.reason}
          </p>
          <p>{t('accounts.blocked.lift')}</p>
        </div>
      ))}

      <div className={cssClasses.usage}>
        <AccountUsage account={account} now={now} isOneLine />
      </div>

      <Row className={cssClasses.setting} label={t('accounts.workers.label')} hint={t('accounts.workers.hint')} hintId={workersHintId}>
        <Select
          className={cssClasses.workers}
          aria-describedby={workersHintId}
          label={t('accounts.workers.label')}
          hideLabel
          value={String(account.maxParallel)}
          disabled={saving}
          options={Array.from({ length: MAX_WORKERS }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))}
          onChange={event => void save({ maxParallel: Number(event.target.value) })}
        />
      </Row>
      {/* Starts again from the saved value, also when another device changes it. */}
      {account.auth === 'api_key' && <Budget key={account.monthlyBudgetUsd ?? 'none'} account={account} save={save} saving={saving} />}

      {open === 'rename' && <RenameDialog account={account} save={save} saving={saving} onClose={close} />}
      {open === 'sign_in' && <CredentialDialog account={account} signIn={signIn} onClose={close} />}
      {open === 'sandbox' && <SandboxDialog account={account} onClose={close} />}
      <Dialog
        open={open === 'remove'}
        title={t('accounts.remove.title', { alias: account.alias })}
        onClose={close}
        actions={
          <>
            <Button onClick={close}>{t('accounts.cancel')}</Button>
            <Button
              kind="danger"
              loading={saving}
              onClick={async () => {
                if (await run(() => service.remove(account.id))) close();
              }}
            >
              {t('accounts.remove.action')}
            </Button>
          </>
        }
      >
        <p>{t('accounts.remove.deleted')}</p>
        <p>{t('accounts.remove.kept', { provider })}</p>
      </Dialog>
    </div>
  );
}

export namespace AccountRow {
  export interface Props {
    account: AccountView;
    now: Ms;
    /** Null while unknown. */
    isLocal: boolean | null;
    /** The element that says "Only on your PC". */
    localNoteId: string;
  }
}
