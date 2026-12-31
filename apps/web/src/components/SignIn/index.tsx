import type { AccountView } from '@orc/contracts';
import { CopyButton } from 'components/CopyButton';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { useOverview } from 'hooks/useLive';
import type { useSignIn } from 'hooks/useSignIn';
import { useTranslation } from 'react-i18next';
import cssClasses from './SignIn.scss';

/**
 * The provider's own sign-in from start to result. The app never sees a password; the owner
 * signs in on the provider's page or in a terminal window on the PC.
 */
export function SignIn({ account, signIn, isStartOutside = false, onDone }: SignIn.Props) {
  const { t } = useTranslation();
  const overview = useOverview();
  const { phase, method, url, duplicateOf, otherRunning, start, cancel } = signIn;
  const provider = t(`rail.provider.${account.provider}`);

  if (phase === 'done') {
    return (
      <div className={cssClasses.wrapper}>
        <p role="status">{account.identity ? t('accounts.sign_in.done_as', { who: account.identity }) : t('accounts.sign_in.done')}</p>
        {account.plan && <p className={cssClasses.hint}>{t('accounts.plan', { plan: account.plan })}</p>}
        <Button kind="primary" onClick={onDone}>
          {t('accounts.done')}
        </Button>
      </div>
    );
  }

  if (phase === 'waiting') {
    return (
      <div className={cssClasses.wrapper}>
        <div className={cssClasses.waiting} role="status">
          <Spinner />
          <span>{t(method === 'terminal' ? 'accounts.sign_in.waiting_terminal' : 'accounts.sign_in.waiting_browser')}</span>
        </div>
        {url && (
          <div className={cssClasses.link}>
            <span>
              {t('accounts.sign_in.open_it')}{' '}
              <a href={url} target="_blank" rel="noopener noreferrer">
                {t('accounts.sign_in.page')}
              </a>
            </span>
            <CopyButton text={url} label={t('accounts.sign_in.copy')} />
          </div>
        )}
        <div className={cssClasses.actions}>
          <Button onClick={() => void cancel()}>{t('accounts.sign_in.cancel')}</Button>
          {method !== 'terminal' && (
            <Button
              kind="ghost"
              onClick={async () => {
                await cancel();
                await start('terminal');
              }}
            >
              {t('accounts.sign_in.terminal')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  const other = overview?.accounts.find(row => row.id === duplicateOf)?.alias;
  return (
    <div className={cssClasses.wrapper}>
      {phase === 'idle' && <p className={cssClasses.hint}>{t('accounts.sign_in.remembered', { provider })}</p>}
      {phase !== 'idle' && (
        <p className={cssClasses.problem} role="alert">
          {phase === 'duplicate' ? t('accounts.sign_in.duplicate', { alias: other ?? t('accounts.sign_in.another') }) : t(`accounts.sign_in.${phase}`)}
        </p>
      )}
      {otherRunning && (
        <p className={cssClasses.problem} role="alert">
          {t('accounts.sign_in.other_running', { provider })}
        </p>
      )}
      <div className={cssClasses.actions}>
        {!(isStartOutside && phase === 'idle') && (
          <Button kind="primary" data-autofocus onClick={() => void start('browser')}>
            {t(phase === 'idle' ? 'accounts.sign_in.browser' : 'accounts.sign_in.again')}
          </Button>
        )}
        <Button kind="ghost" onClick={() => void start('terminal')}>
          {t('accounts.sign_in.terminal')}
        </Button>
      </div>
    </div>
  );
}

export namespace SignIn {
  export interface Props {
    account: AccountView;
    /** The caller's, so closing its dialog can cancel a sign-in that is still waiting. */
    signIn: ReturnType<typeof useSignIn>;
    /** While nothing has started, the button for the browser is the caller's, as its main button. */
    isStartOutside?: boolean;
    onDone: () => void;
  }
}
