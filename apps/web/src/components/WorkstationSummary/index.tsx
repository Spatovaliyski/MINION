import { quotaLevel, type AccountView, type Ms, type QuotaLevel } from '@orc/contracts';
import classnames from 'classnames';
import { StatusMark } from 'components/StatusMark';
import { useConnection, useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import { useLiveSystem } from 'hooks/useSystem';
import { Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { accountStatus } from 'utils/accounts';
import { allSlots, helpersIn } from 'utils/machines';
import { formatReset } from 'utils/resetTime';
import cssClasses from './WorkstationSummary.scss';

const AGE_TICK_MS = 30_000;

const TONES: Record<QuotaLevel, 'normal' | 'warn' | 'stop'> = { unknown: 'normal', normal: 'normal', warn: 'warn', wind_down: 'warn', stop: 'stop' };

/** The window that is closest to its limit, or null. After its reset a reading says nothing about one. */
const fullest = ({ readings }: AccountView, now: Ms): number | null => {
  const used = readings.filter(({ resetsAt }) => resetsAt === null || resetsAt > now).flatMap(({ usedPct }) => (usedPct === null ? [] : [usedPct]));
  return used.length === 0 ? null : Math.max(...used);
};

/** What an account has left, or null when nobody knows, and its state. */
const leftOf = (account: AccountView, now: Ms) => {
  const used = fullest(account, now);
  return { pct: used === null ? null : Math.floor(Math.min(used, 100)), tone: TONES[quotaLevel(used)], status: accountStatus(account, now) };
};

function AccountBar({ account, pct }: { account: AccountView; pct: number | null }) {
  const { t } = useTranslation();
  // A progress element at 0 would read as "nothing used".
  if (pct === null) return <span className={cssClasses.unknown} role="img" aria-label={t('usage.unknown')} />;
  return <progress className={cssClasses.bar} aria-label={account.alias} max={100} value={pct} />;
}

function AccountLine({ account, now }: { account: AccountView; now: Ms }) {
  const { t } = useTranslation();
  const { pct, tone, status } = leftOf(account, now);

  return (
    <span className={classnames(cssClasses.line, cssClasses[tone])}>
      <span className={cssClasses.alias}>{account.alias}</span>
      <AccountBar account={account} pct={pct} />
      <span className={cssClasses.value}>
        {/* Also a paused or signed-out account, whose bar would read as ready to work. */}
        {status.tone !== 'ok' && <StatusMark tone={status.tone} label={t(status.key, { time: status.time && formatReset(status.time, now, t) })} isIconOnly />}
        {pct === null ? '?' : t('rail.percent', { pct })}
      </span>
    </span>
  );
}

/**
 * The computer and what each account has left, in as little room as it takes. For the foot of the
 * side bar while the workstation column is closed; pressing it opens the column. Small, it is an
 * icon with a bar for each account, and says the rest on hover and to a screen reader.
 */
export function WorkstationSummary({ isSmall = false, onOpen }: WorkstationSummary.Props) {
  const { t } = useTranslation();
  const { connection } = useConnection();
  const accounts = useOverview()?.accounts ?? [];
  const system = useLiveSystem();
  const now = useNow(AGE_TICK_MS);
  const isAway = connection !== 'online';
  // One line for any number of them. The column says which is which.
  const lent = allSlots(helpersIn(useMachines().machines));
  const helpers = isAway || lent === null ? null : t('linked.rail.summary_slots', lent);
  const computer = system?.computerName ?? t('sidebar.this_computer');
  // While the PC is away, its last numbers say nothing about who works.
  const state = isAway ? t(`connection.${connection}`) : system && t('rail.workers', { inUse: system.slots.worker.inUse, total: system.slots.worker.total });

  if (isSmall) {
    const rows = accounts.map(account => {
      const { pct, tone, status } = leftOf(account, now);
      const word = t(status.key, { time: status.time && formatReset(status.time, now, t) });
      const left = pct === null ? t('usage.unknown') : t('rail.percent', { pct });
      return { account, pct, tone, status, word, line: `${account.alias}: ${status.tone === 'ok' ? left : `${left}, ${word}`}` };
    });
    const label = [t('workspace.open_workstation'), state ? `${computer}: ${state}` : computer, ...(helpers ? [`${t('linked.rail.summary')}: ${helpers}`] : []), ...rows.map(({ line }) => line)].join('\n');
    return (
      <button type="button" className={classnames(cssClasses.summary, cssClasses.small)} aria-label={label} title={label} onClick={onOpen}>
        <Monitor size={16} strokeWidth={1.75} className={classnames(isAway && cssClasses.away)} aria-hidden />
        {rows.map(({ account, pct, tone, status, word }) => (
          <span key={account.id} className={classnames(cssClasses.short, cssClasses[tone])} aria-hidden>
            {/* No room for both, and a bar would read as ready to work. */}
            {status.tone === 'ok' ? <AccountBar account={account} pct={pct} /> : <StatusMark tone={status.tone} label={word} isIconOnly />}
          </span>
        ))}
      </button>
    );
  }

  return (
    <button type="button" className={cssClasses.summary} title={t('workspace.open_workstation')} onClick={onOpen}>
      <span className={cssClasses.head}>
        <Monitor size={14} strokeWidth={1.75} aria-hidden />
        <span className={cssClasses.computer}>{computer}</span>
        <span className={classnames(cssClasses.state, isAway && cssClasses.away)}>{state}</span>
      </span>
      {helpers && (
        <span className={cssClasses.head}>
          <span className={cssClasses.computer}>{t('linked.rail.summary')}</span>
          <span className={cssClasses.state}>{helpers}</span>
        </span>
      )}
      {accounts.map(account => (
        <AccountLine key={account.id} account={account} now={now} />
      ))}
      {/* A title alone would not be part of the name, which would then be numbers only. */}
      <span className={cssClasses.hidden}>{t('workspace.open_workstation')}</span>
    </button>
  );
}

export namespace WorkstationSummary {
  export interface Props {
    /** For the small side bar. */
    isSmall?: boolean;
    onOpen: () => void;
  }
}
