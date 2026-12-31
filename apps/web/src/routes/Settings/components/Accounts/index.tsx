import { AddAccount } from 'components/AddAccount';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Group } from 'components/Group';
import { Button } from 'components/ui/Button';
import { useEnvironment } from 'hooks/useEnvironment';
import { useOverview } from 'hooks/useLive';
import { useNow } from 'hooks/useNow';
import { useRefreshAccounts } from 'hooks/useRefreshAccounts';
import { Info, Plus, RefreshCw, UserRound } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { doubledSubscriptions } from 'utils/accounts';
import { AccountRow } from '../AccountRow';
import { SettingsActions } from '../SettingsActions';
import cssClasses from './Accounts.scss';

const AGE_TICK_MS = 30_000;

/** Settings > Accounts: every login the agents can use. */
export function Accounts() {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts ?? [];
  const { isLocal } = useEnvironment();
  const now = useNow(AGE_TICK_MS);
  const { refreshing, refresh } = useRefreshAccounts();
  const [adding, setAdding] = React.useState(false);
  const localNoteId = React.useId();

  return (
    <>
      <SettingsActions>
        <Button icon={<RefreshCw aria-hidden />} loading={refreshing} disabled={accounts.length === 0} onClick={() => void refresh(accounts.map(account => account.id))}>
          {t('accounts.check')}
        </Button>
        <Button
          kind="primary"
          icon={<Plus aria-hidden />}
          disabled={isLocal !== true}
          aria-describedby={isLocal === false ? localNoteId : undefined}
          onClick={() => setAdding(true)}
        >
          {t('accounts.add.title')}
        </Button>
      </SettingsActions>
      {doubledSubscriptions(accounts).map(provider => (
        <p key={provider} className={cssClasses.warning}>
          {t('accounts.doubled', { provider: t(`rail.provider.${provider}`) })}
        </p>
      ))}
      <div className={cssClasses.accounts}>
        <Group>
          {accounts.length === 0 ? (
            <EmptyPlaceholder isRow icon={UserRound} message={t('accounts.empty')} />
          ) : (
            <div role="list">
              {accounts.map(account => (
                <AccountRow key={account.id} account={account} now={now} isLocal={isLocal} localNoteId={localNoteId} />
              ))}
            </div>
          )}
        </Group>
        <p className={cssClasses.note}>
          <Info size={14} strokeWidth={1.75} aria-hidden />
          <span id={localNoteId}>{t('accounts.pc_only_note')}</span>
        </p>
      </div>
      <AddAccount open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
