import { quotaLevel, type AccountView, type Ms, type QuotaLevel, type QuotaReading } from '@orc/contracts';
import classnames from 'classnames';
import { StatusMark } from 'components/StatusMark';
import { useConnection, useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import { useLiveSystem } from 'hooks/useSystem';
import type { TFunction } from 'i18next';
import { Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { accountStatus, KNOWN_WINDOWS } from 'utils/accounts';
import { allSlots, helpersIn } from 'utils/machines';
import { formatReset, timeLeft } from 'utils/resetTime';
import cssClasses from './WorkstationSummary.scss';

const AGE_TICK_MS = 30_000;
/** The window that ends soonest and stops an agent most often. */
const SHORT_WINDOW_MINUTES = 5 * 60;
/** Lower than the levels of the scheduler: what is left of a week has to last for days. */
const WEEK_WARN_PCT = 70;
const WEEK_STOP_PCT = 90;

const TONES: Record<QuotaLevel, 'normal' | 'warn' | 'stop'> = { unknown: 'normal', normal: 'normal', warn: 'warn', wind_down: 'warn', stop: 'stop' };

/** After its reset a reading says nothing about a limit. */
const holds = ({ resetsAt }: QuotaReading, now: Ms): boolean => resetsAt === null || resetsAt > now;

const wholePct = (used: number | null): number | null => (used === null ? null : Math.floor(Math.min(used, 100)));

/** The window that is closest to its limit, or null. */
const fullest = ({ readings }: AccountView, now: Ms): number | null => {
  const used = readings.filter(reading => holds(reading, now)).flatMap(({ usedPct }) => (usedPct === null ? [] : [usedPct]));
  return used.length === 0 ? null : Math.max(...used);
};

/** When the 5-hour window starts again, and what of it is used where the bar shows another window. Null when nobody knows. */
const shortReset = ({ readings }: AccountView, shownPct: number | null, now: Ms, t: TFunction): string | null => {
  const reading = readings.find(({ minutes, resetsAt }) => minutes === SHORT_WINDOW_MINUTES && resetsAt !== null && resetsAt > now);
  if (!reading) return null;
  const left = timeLeft(reading.resetsAt! - now, t);
  const pct = wholePct(reading.usedPct);
  return pct === null || pct === shownPct ? t('rail.short_reset', { left }) : t('rail.short_used', { pct, left });
};

/**
 * What the card shows of an account. The bar is always the 5-hour window, so an account that reports only
 * other ones has none. Its line is then the week or, without one, the fullest of the rest, such as a month.
 * With nothing to say in the line either, the bar is there and says that nobody knows.
 */
const limitsOf = ({ readings }: AccountView, now: Ms) => {
  const short = readings.find(({ label }) => label === '5h');
  const week = readings.find(({ label }) => label === 'weekly');
  const rest = short || week ? [] : readings.filter(reading => holds(reading, now)).sort((a, b) => (b.usedPct ?? -1) - (a.usedPct ?? -1));
  const found = week ?? rest[0];
  const long = found && holds(found, now) && found.usedPct !== null ? found : null;
  return { hasBar: short !== undefined || long === null, shortPct: short && holds(short, now) ? short.usedPct : null, long };
};

/** What an account has left, or null when nobody knows, and its state. */
const leftOf = (account: AccountView, now: Ms) => {
  const used = fullest(account, now);
  return { pct: wholePct(used), tone: TONES[quotaLevel(used)], status: accountStatus(account, now) };
};

function AccountBar({ account, pct }: { account: AccountView; pct: number | null }) {
  const { t } = useTranslation();
  // A progress element at 0 would read as "nothing used".
  if (pct === null) return <span className={cssClasses.unknown} role="img" aria-label={t('usage.unknown')} />;
  return <progress className={cssClasses.bar} aria-label={account.alias} max={100} value={pct} />;
}

/** The limit below the bar, named, because the bar shows another one. */
function LongLimit({ reading: { label, usedPct, resetsAt }, now }: { reading: QuotaReading; now: Ms }) {
  const { t } = useTranslation();
  const pct = wholePct(usedPct) ?? 0;
  const name = label === 'weekly' ? t('rail.week') : KNOWN_WINDOWS.includes(label) ? t(`rail.window.${label}`) : label;
  return (
    <span className={cssClasses.reset}>
      {name}: <span className={classnames(pct >= WEEK_STOP_PCT ? cssClasses.full : pct >= WEEK_WARN_PCT && cssClasses.high)}>{t('rail.percent', { pct })}</span>
      {resetsAt !== null && t('rail.and_resets', { left: timeLeft(resetsAt - now, t) })}
    </span>
  );
}

function AccountLine({ account, now }: { account: AccountView; now: Ms }) {
  const { t } = useTranslation();
  const { hasBar, shortPct, long } = limitsOf(account, now);
  const pct = wholePct(shortPct);
  const status = accountStatus(account, now);

  return (
    <span className={classnames(cssClasses.line, cssClasses[TONES[quotaLevel(shortPct)]])}>
      <span className={classnames(cssClasses.alias, !hasBar && cssClasses.wide)}>{account.alias}</span>
      {hasBar && <AccountBar account={account} pct={pct} />}
      <span className={cssClasses.value}>
        {/* Also a paused or signed-out account, whose bar would read as ready to work. */}
        {status.tone !== 'ok' && <StatusMark tone={status.tone} label={t(status.key, { time: status.time && formatReset(status.time, now, t) })} isIconOnly />}
        {hasBar && (pct === null ? '?' : t('rail.percent', { pct }))}
      </span>
      {long && <LongLimit reading={long} now={now} />}
    </span>
  );
}

/**
 * How busy the computer is and what each account has left, in as little room as it takes. For the foot of the
 * side bar while the side panel shows something else; pressing it shows all of it there. Small, it is an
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
  const load =
    isAway || !system
      ? []
      : [
          { name: t('rail.cpu'), value: t('rail.percent', { pct: Math.round(system.cpuPct) }) },
          { name: t('rail.memory'), value: t('rail.percent', { pct: system.ramTotal > 0 ? Math.round(((system.ramTotal - system.ramFree) / system.ramTotal) * 100) : 0 }) },
          { name: t('rail.workers'), value: t('rail.workers_used', { inUse: system.slots.worker.inUse, total: system.slots.worker.total }) },
        ];
  const state = isAway ? t(`connection.${connection}`) : load.map(({ name, value }) => `${name} ${value}`).join(', ');

  if (isSmall) {
    const rows = accounts.map(account => {
      const { pct, tone, status } = leftOf(account, now);
      const word = t(status.key, { time: status.time && formatReset(status.time, now, t) });
      const left = pct === null ? t('usage.unknown') : t('rail.percent', { pct });
      const parts = [left, ...(status.tone === 'ok' ? [] : [word]), shortReset(account, pct, now, t)].filter(Boolean);
      return { account, pct, tone, status, word, line: `${account.alias}: ${parts.join(', ')}` };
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
        {isAway && <span className={classnames(cssClasses.state, cssClasses.away)}>{state}</span>}
      </span>
      {load.length > 0 && (
        <span className={cssClasses.load}>
          {load.map(({ name, value }) => (
            <span key={name} className={cssClasses.part}>
              <span>{name} </span>
              <span className={cssClasses.number}>{value}</span>
            </span>
          ))}
        </span>
      )}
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
