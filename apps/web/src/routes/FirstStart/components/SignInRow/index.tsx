import type { AccountView, AuthKind, ProviderId } from '@orc/contracts';
import { ApiKeyForm } from 'components/ApiKeyForm';
import { CopyButton } from 'components/CopyButton';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { useAction } from 'hooks/useAction';
import { useAddedAccount } from 'hooks/useAddedAccount';
import { useSignIn } from 'hooks/useSignIn';
import { CircleCheck } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AccountsService } from 'services/Accounts';
import { AgentRow } from '../AgentRow';
import cssClasses from './SignInRow.scss';

/** The row once there is an account: its sign-in or key, up to when it can work. */
function WithAccount({ account, isGone, startsNow, disabled, onAgain, onDiscard }: WithAccountProps) {
  const { t } = useTranslation();
  const signIn = useSignIn(account);
  const { phase, method, url, otherRunning, start, cancel } = signIn;
  const hasStarted = React.useRef(false);
  const provider = t(`setup.program.${account.provider}`);

  React.useEffect(() => {
    if (!startsNow || hasStarted.current) return;
    hasStarted.current = true;
    void start('browser');
  }, [startsNow]);

  if (!isGone && account.status === 'ready') {
    return (
      <AgentRow
        provider={account.provider}
        hint={account.identity ?? t('firstStart.ready')}
        end={
          <span className={cssClasses.done}>
            <CircleCheck size={16} strokeWidth={2} aria-hidden />
            {t('firstStart.signed_in')}
          </span>
        }
      />
    );
  }

  const discard = onDiscard && (
    <Button kind="ghost" disabled={disabled} onClick={onDiscard}>
      {t('firstStart.cancel')}
    </Button>
  );

  if (!isGone && account.auth === 'api_key') {
    return (
      <AgentRow provider={account.provider} hint={t('firstStart.key_hint')} end={discard}>
        <div className={cssClasses.key}>
          <ApiKeyForm account={account} onDone={() => {}} />
        </div>
      </AgentRow>
    );
  }

  if (!isGone && phase === 'waiting') {
    return (
      <AgentRow
        provider={account.provider}
        hint={<span role="status">{t(method === 'terminal' ? 'firstStart.waiting_terminal' : 'firstStart.waiting')}</span>}
        end={
          <>
            {discard ?? (
              <Button kind="ghost" onClick={() => void cancel()}>
                {t('firstStart.cancel')}
              </Button>
            )}
            <Spinner />
          </>
        }
      >
        {url && (
          <p className={cssClasses.link}>
            {t('accounts.sign_in.open_it')}
            <a href={url} target="_blank" rel="noopener noreferrer">
              {t('accounts.sign_in.page')}
            </a>
            <CopyButton text={url} label={t('accounts.sign_in.copy')} />
          </p>
        )}
      </AgentRow>
    );
  }

  const problem = () => {
    if (otherRunning) return t('accounts.sign_in.other_running', { provider });
    if (phase === 'duplicate') return t('accounts.sign_in.duplicate', { alias: t('accounts.sign_in.another') });
    if (isGone) return t('accounts.add.gone');
    return phase === 'failed' || phase === 'cancelled' ? t(`accounts.sign_in.${phase}`) : null;
  };
  const text = problem();
  return (
    <AgentRow
      provider={account.provider}
      hint={t(`firstStart.maker.${account.provider}`)}
      end={
        <>
          {!isGone && discard}
          <Button disabled={disabled} onClick={isGone ? onAgain : () => void start('browser')}>
            {t(text ? 'accounts.sign_in.again' : 'accounts.sign_in.start')}
          </Button>
        </>
      }
    >
      {text && (
        <>
          <p className={cssClasses.problem} role="alert">
            {text}
          </p>
          {!isGone && phase === 'failed' && (
            <Button size="sm" kind="ghost" disabled={disabled} onClick={() => void start('terminal')}>
              {t('accounts.sign_in.terminal')}
            </Button>
          )}
        </>
      )}
    </AgentRow>
  );
}

interface WithAccountProps {
  account: AccountView;
  /** It was in the app and isn't any more, as when its login belongs to another account. */
  isGone: boolean;
  /** Just added for a sign-in, which begins now. */
  startsNow: boolean;
  disabled: boolean;
  onAgain: () => void;
  /** Only for an account that this row added. */
  onDiscard?: () => void;
}

/**
 * Signs in to one agent. The account is made at the press of the button and named after the agent, so
 * nothing is asked that can be answered later. A cancelled one leaves nothing behind.
 */
export function SignInRow({ provider, accounts, disabled }: SignInRow.Props) {
  const { t } = useTranslation();
  const [service] = React.useState(() => new AccountsService());
  const { busy, run } = useAction();
  const flow = useAddedAccount();
  const [startsNow, setStartsNow] = React.useState(false);
  const own = accounts.filter(account => account.provider === provider);
  const account = flow.account ?? own.find(({ status }) => status === 'ready') ?? own[0];

  const add = async (auth: AuthKind) => {
    const added = await run(() => service.add(provider, auth, t(`rail.provider.${provider}`)));
    if (!added) return;
    setStartsNow(auth === 'subscription');
    flow.restart();
    flow.setAdded(added.value);
  };

  if (account) {
    return (
      <WithAccount
        key={account.id}
        account={account}
        isGone={flow.isGone}
        startsNow={flow.account !== null && startsNow}
        disabled={disabled || busy}
        onAgain={() => void add('subscription')}
        onDiscard={
          flow.account
            ? async () => {
                if (await run(() => service.remove(account.id))) flow.restart();
              }
            : undefined
        }
      />
    );
  }

  return (
    <AgentRow
      provider={provider}
      hint={t(`firstStart.maker.${provider}`)}
      end={
        <>
          <Button kind="ghost" disabled={disabled || busy} onClick={() => void add('api_key')}>
            {t('firstStart.use_key')}
          </Button>
          <Button loading={busy} disabled={disabled} onClick={() => void add('subscription')}>
            {t('accounts.sign_in.start')}
          </Button>
        </>
      }
    />
  );
}

export namespace SignInRow {
  export interface Props {
    provider: ProviderId;
    /** All of them. */
    accounts: readonly AccountView[];
    disabled: boolean;
  }
}
