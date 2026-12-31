import type { AccountView, AuthKind, ProviderId, SetupView } from '@orc/contracts';
import classnames from 'classnames';
import { ApiKeyForm } from 'components/ApiKeyForm';
import { Group } from 'components/Group';
import { InstallProgress } from 'components/InstallProgress';
import { LocalOnly } from 'components/LocalOnly';
import { ProviderTile } from 'components/ProviderTile';
import { Row } from 'components/Row';
import { SignIn } from 'components/SignIn';
import { StatusMark } from 'components/StatusMark';
import { Button } from 'components/ui/Button';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { TextField } from 'components/ui/TextField';
import { useAction } from 'hooks/useAction';
import { useAddedAccount } from 'hooks/useAddedAccount';
import { useEnvironment } from 'hooks/useEnvironment';
import { useInstall } from 'hooks/useInstall';
import { useNow } from 'hooks/useNow';
import { useSignIn } from 'hooks/useSignIn';
import { Info } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AccountsService } from 'services/Accounts';
import { accountStatus } from 'utils/accounts';
import { formatDateTime } from 'utils/dateFormat';
import { paths } from 'utils/paths';
import { formatBytes } from 'utils/quantity';
import { Step } from '../Step';
import cssClasses from './AccountStep.scss';

const PROVIDERS: readonly ProviderId[] = ['claude', 'codex'];
const AUTH_KINDS: readonly AuthKind[] = ['subscription', 'api_key'];
const STATUS_TICK_MS = 30_000;

/**
 * Which kind of account there will be, and its name. Creating it is what the main button does, after
 * installing the program where the PC lacks it.
 */
function Details({ programs, onInstalled, onAdded, ...step }: Pick<AccountStep.Props, 'heading' | 'isMoved' | 'programs' | 'onInstalled' | 'onBack'> & { onAdded: (account: AccountView) => void }) {
  const { t } = useTranslation();
  const { isLocal, isDemo } = useEnvironment();
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();
  const [picked, setPicked] = React.useState<ProviderId>();
  const [auth, setAuth] = React.useState<AuthKind>('subscription');
  const [alias, setAlias] = React.useState('');
  const formId = React.useId();
  const hintId = React.useId();
  const localNoteId = React.useId();

  // Simulated agents need no program.
  const missing = (provider: ProviderId) => (isDemo ? undefined : programs.find(program => program.name === provider && program.status !== 'ok'));
  const provider = picked ?? (missing('claude') && !missing('codex') ? 'codex' : 'claude');
  const lacks = missing(provider);

  const add = async (to: ProviderId) => {
    const added = await run(() => service.add(to, auth, alias.trim()));
    if (added) onAdded(added.value);
  };
  /** What the owner pressed the button for here. Any other install that runs only gets shown. */
  const addsAfter = React.useRef<ProviderId | null>(null);
  const { install, isInstalling, starting, stopping, start, stop } = useInstall(isLocal === true, name => {
    onInstalled();
    if (addsAfter.current === name) void add(name);
    addsAfter.current = null;
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!lacks) return add(provider);
    addsAfter.current = provider;
    await start(provider);
  };
  const label = () => {
    if (lacks) return auth === 'subscription' ? 'setup.install_sign_in' : 'setup.install_next';
    return auth === 'subscription' ? 'accounts.sign_in.browser' : 'accounts.add.next';
  };

  return (
    <Step
      heading={step.heading}
      isMoved={step.isMoved}
      back={step.onBack}
      action={
        <Button
          size="lg"
          type="submit"
          form={formId}
          kind="primary"
          loading={busy || starting || isInstalling}
          disabled={alias.trim() === '' || isLocal !== true || lacks?.offer === null}
          aria-describedby={isLocal === false ? localNoteId : undefined}
        >
          {t(label())}
        </Button>
      }
    >
      <form id={formId} className={cssClasses.form} onSubmit={event => void submit(event)}>
        <fieldset className={cssClasses.providers}>
          <legend className={cssClasses.legend}>{t('accounts.add.provider')}</legend>
          {PROVIDERS.map(id => {
            const program = missing(id);
            const state = program?.offer ? t('setup.program_offer', { size: formatBytes(program.offer.downloadBytes) }) : t(program ? 'setup.program_missing' : 'setup.program_found');
            return (
              <label key={id} className={classnames(cssClasses.provider, id === provider && cssClasses.chosen)}>
                <ProviderTile provider={id} />
                <span className={cssClasses.words}>
                  <span className={cssClasses.name}>{t(`rail.provider.${id}`)}</span>
                  <span className={cssClasses.found}>{state}</span>
                </span>
                <input type="radio" name="provider" checked={id === provider} disabled={isInstalling || program?.offer === null} onChange={() => setPicked(id)} />
              </label>
            );
          })}
        </fieldset>
        <Group>
          <Row label={t('accounts.add.kind')}>
            <SegmentedControl
              label={t('accounts.add.kind')}
              options={AUTH_KINDS.map(value => ({ value, label: t(`accounts.kind.${value}`) }))}
              value={auth}
              disabled={isInstalling}
              onChange={setAuth}
            />
          </Row>
          <Row className={cssClasses['name-row']} label={t('accounts.add.name')} hint={t('accounts.add.name_hint')} hintId={hintId}>
            <TextField
              className={cssClasses.alias}
              label={t('accounts.add.name')}
              hideLabel
              aria-describedby={hintId}
              maxLength={60}
              autoComplete="off"
              disabled={isInstalling}
              value={alias}
              onChange={event => setAlias(event.target.value)}
            />
          </Row>
        </Group>
      </form>
      {/* MINION can't install it here, so this step would otherwise be a dead end. */}
      {lacks?.offer === null && (
        <p role="status">
          {t('setup.need_agent')} <Link to={paths.agents}>{t('setup.open_agents')}</Link>
        </p>
      )}
      {install && <InstallProgress install={install} stopping={stopping} onStop={() => void stop()} />}
      <p className={cssClasses.info}>
        <Info size={16} strokeWidth={1.75} aria-hidden />
        <span>
          {auth === 'subscription' && `${t('accounts.sign_in.remembered', { provider: t(`rail.provider.${provider}`) })} `}
          {t('setup.own_login')}
        </span>
      </p>
      {isLocal === false && <LocalOnly id={localNoteId} />}
    </Step>
  );
}

interface CredentialProps extends Pick<AccountStep.Props, 'heading' | 'isMoved' | 'onBack' | 'onNext'> {
  account: AccountView;
  /** It was in the app and isn't any more. */
  isGone: boolean;
  /** Just added, so the sign-in that the button promised begins now. */
  startsSignIn: boolean;
  onRestart: () => void;
}

/** What the new account needs after it was created: a key, or the provider's sign-in. */
function Credential({ account, isGone, startsSignIn, onRestart, heading, isMoved, onBack, onNext }: CredentialProps) {
  const { t } = useTranslation();
  const signIn = useSignIn(account);
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();
  const hasStarted = React.useRef(false);
  const keyFormId = React.useId();
  const [isSaving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!startsSignIn || hasStarted.current) return;
    hasStarted.current = true;
    void signIn.start('browser');
  }, [startsSignIn]);

  // Left open, it would block the provider's next sign-in without anything to show for it.
  const leave = (to: () => void) => () => {
    if (signIn.phase === 'waiting') void signIn.cancel();
    to();
  };

  if (isGone) {
    return (
      <Step
        heading={heading}
        isMoved={isMoved}
        back={onBack}
        action={
          <Button size="lg" kind="primary" onClick={onRestart}>
            {t('accounts.add.restart')}
          </Button>
        }
      >
        <p className={cssClasses.warning} role="alert">
          {signIn.duplicateOf === null ? t('accounts.add.gone') : t('accounts.sign_in.duplicate', { alias: t('accounts.sign_in.another') })}
        </p>
      </Step>
    );
  }

  return (
    <Step
      heading={heading}
      isMoved={isMoved}
      back={leave(onBack)}
      action={
        account.auth === 'api_key' ? (
          <>
            <Button size="lg" kind="ghost" onClick={onNext}>
              {t('setup.sign_in_later')}
            </Button>
            <Button size="lg" kind="primary" type="submit" form={keyFormId} loading={isSaving}>
              {t('accounts.key.save')}
            </Button>
          </>
        ) : signIn.phase === 'idle' ? (
          <>
            <Button size="lg" kind="ghost" onClick={leave(onNext)}>
              {t('setup.sign_in_later')}
            </Button>
            <Button size="lg" kind="primary" onClick={() => void signIn.start('browser')}>
              {t('accounts.sign_in.browser')}
            </Button>
          </>
        ) : (
          <Button size="lg" onClick={leave(onNext)}>
            {t('setup.sign_in_later')}
          </Button>
        )
      }
    >
      <Group title={account.alias} description={t(`rail.provider.${account.provider}`)}>
        <div className={cssClasses.credential}>
          {account.auth === 'api_key' ? <ApiKeyForm account={account} outside={{ formId: keyFormId, onBusy: setSaving }} onDone={() => {}} /> : <SignIn account={account} signIn={signIn} isStartOutside onDone={onNext} />}
          {signIn.phase === 'duplicate' && (
            <Button
              kind="danger"
              size="sm"
              loading={busy}
              onClick={async () => {
                if (await run(() => service.remove(account.id))) onRestart();
              }}
            >
              {t('accounts.add.discard')}
            </Button>
          )}
        </div>
      </Group>
    </Step>
  );
}

/**
 * The account step of the first start: the add and sign-in flow of the accounts page, inside the
 * page. An account that exists counts as done.
 */
export function AccountStep({ heading, isMoved, programs, onInstalled, accounts, onBack, onNext }: AccountStep.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const now = useNow(STATUS_TICK_MS);
  const flow = useAddedAccount();
  const [startsSignIn, setStartsSignIn] = React.useState(false);

  if (flow.account && flow.account.status !== 'ready') {
    return (
      <Credential
        key={flow.account.id}
        account={flow.account}
        isGone={flow.isGone}
        startsSignIn={startsSignIn}
        onRestart={flow.restart}
        {...{ heading, isMoved, onBack, onNext }}
      />
    );
  }

  if (accounts.length === 0) {
    return (
      <Details
        {...{ heading, isMoved, programs, onInstalled, onBack }}
        onAdded={account => {
          setStartsSignIn(account.auth === 'subscription');
          flow.setAdded(account);
        }}
      />
    );
  }

  return (
    <Step
      // Above an account that is listed, "add your first one" would read as if nothing was added.
      heading={heading && { title: t('setup.steps.account.title_done', { count: accounts.length }), text: t('setup.steps.account.text_done') }}
      isMoved={isMoved}
      back={onBack}
      action={
        <Button size="lg" kind="primary" onClick={onNext}>
          {t('setup.next')}
        </Button>
      }
    >
      <Group>
        {accounts.map(account => {
          const status = accountStatus(account, now);
          const needsSignIn = account.status !== 'ready';
          return (
            <div key={account.id} className={cssClasses.account}>
              <ProviderTile provider={account.provider} />
              <span className={cssClasses.words}>
                <span className={cssClasses.alias}>{account.alias}</span>
                <span className={cssClasses.found}>{t(`rail.provider.${account.provider}`)}</span>
              </span>
              <StatusMark tone={status.tone} label={t(status.key, { time: status.time && formatDateTime(status.time) })} />
              {needsSignIn && (
                <Button
                  size="sm"
                  disabled={isLocal !== true}
                  onClick={() => {
                    setStartsSignIn(false);
                    flow.restart();
                    flow.setAdded(account);
                  }}
                >
                  {t('accounts.sign_in.start')}
                </Button>
              )}
            </div>
          );
        })}
      </Group>
      {isLocal === false && <LocalOnly />}
    </Step>
  );
}

export namespace AccountStep {
  export interface Props extends Pick<Step.Props, 'heading' | 'isMoved'> {
    /** To say which provider's program is there. */
    programs: SetupView['programs'];
    /** The PC has another program than before. */
    onInstalled: () => void;
    accounts: readonly AccountView[];
    onBack: () => void;
    onNext: () => void;
  }
}
