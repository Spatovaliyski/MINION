import type { AccountView, Ms, QuotaReading } from '@orc/contracts';
import { UsageBar } from 'components/ui/UsageBar';
import { useTranslation } from 'react-i18next';
import { KNOWN_WINDOWS } from 'utils/accounts';
import { formatAge } from 'utils/dateFormat';
import cssClasses from './AccountUsage.scss';

const newest = (readings: readonly QuotaReading[]): Ms | null =>
  readings.length === 0 ? null : Math.max(...readings.map(reading => reading.observedAt));

/** What an account has left, and how old that knowledge is. */
export function AccountUsage({ account, now, isOneLine = false }: AccountUsage.Props) {
  const { t } = useTranslation();
  const observedAt = newest(account.readings);

  return (
    <>
      {account.readings.map(reading => (
        <UsageBar
          key={reading.label}
          label={KNOWN_WINDOWS.includes(reading.label) ? t(`rail.window.${reading.label}`) : reading.label}
          usedPct={reading.usedPct}
          resetsAt={reading.resetsAt}
          observedAt={reading.observedAt}
          now={now}
          isOneLine={isOneLine}
        />
      ))}
      {account.readings.length === 0 && <UsageBar label={t('rail.usage')} usedPct={null} resetsAt={null} observedAt={null} now={now} />}
      <div className={cssClasses.ages}>
        {observedAt !== null && <span>{t('rail.updated', { age: formatAge(observedAt, now) })}</span>}
        {account.checkedAt !== null && <span>{t('rail.checked', { age: formatAge(account.checkedAt, now) })}</span>}
      </div>
    </>
  );
}

export namespace AccountUsage {
  export interface Props {
    account: AccountView;
    /** A ticking time, so ages stay current without new readings. */
    now: Ms;
    /** As `UsageBar.isOneLine`. */
    isOneLine?: boolean;
  }
}
