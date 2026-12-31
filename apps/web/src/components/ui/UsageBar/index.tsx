import { isStale, quotaLevel, type Ms, type QuotaLevel } from '@orc/contracts';
import classnames from 'classnames';
import { useTranslation } from 'react-i18next';
import { formatAge } from 'utils/dateFormat';
import { formatReset } from 'utils/resetTime';
import cssClasses from './UsageBar.scss';

// The thresholds come from the contracts, so the bar and the scheduler can't disagree.
const LEVELS: Record<QuotaLevel, { tone: string; text?: string }> = {
  unknown: { tone: 'normal' },
  normal: { tone: 'normal' },
  warn: { tone: 'warn', text: 'usage.level.warn' },
  wind_down: { tone: 'warn', text: 'usage.level.windDown' },
  stop: { tone: 'stop', text: 'usage.level.stop' },
};

/** One quota window of an account: the measured share, and in words what it means. */
export function UsageBar({ label, usedPct, resetsAt, observedAt, now = Date.now(), isOneLine = false }: UsageBar.Props) {
  const { t } = useTranslation();
  // After its reset time a reading says nothing about a limit any more.
  const hasReset = resetsAt !== null && resetsAt <= now;
  const { tone, text } = LEVELS[hasReset ? 'normal' : quotaLevel(usedPct)];
  const time = resetsAt === null ? null : formatReset(resetsAt, now, t);
  const levelText = text === 'usage.level.stop' && time === null ? 'usage.level.stop_no_reset' : text;
  const isJoined = isOneLine && tone === 'warn' && time !== null;

  return (
    <div className={classnames(cssClasses.wrapper, cssClasses[tone])}>
      <div className={cssClasses.header}>
        <span>{label}</span>
        <span className={cssClasses.value}>{usedPct === null ? '' : t('usage.used', { pct: Math.floor(usedPct) })}</span>
      </div>
      {usedPct === null ? (
        // A progress element at 0 would read as "nothing used".
        <div className={cssClasses.unknown} role="img" aria-label={`${label}: ${t('usage.unknown')}`} />
      ) : (
        <progress className={cssClasses.bar} aria-label={label} max={100} value={Math.min(usedPct, 100)} />
      )}
      {usedPct === null && <div className={cssClasses.note}>{t('usage.unknown')}</div>}
      {levelText && usedPct !== null && (
        <div className={cssClasses.level}>
          {isJoined ? t('usage.level.with_reset', { level: t(levelText), resets: t('usage.resets', { time }) }) : t(levelText, { time })}
        </div>
      )}
      {hasReset && <div className={cssClasses.note}>{t('usage.reset_passed')}</div>}
      {!hasReset && !isJoined && time !== null && tone !== 'stop' && <div className={cssClasses.note}>{t('usage.resets', { time })}</div>}
      {observedAt !== null && isStale(observedAt, now) && (
        <div className={cssClasses.note}>{t('usage.stale', { age: formatAge(observedAt, now) })}</div>
      )}
    </div>
  );
}

export namespace UsageBar {
  export interface Props {
    label: string;
    /** Null means unknown, which is never the same as 0. */
    usedPct: number | null;
    resetsAt: Ms | null;
    observedAt: Ms | null;
    /** Pass a ticking value to keep the time left and the staleness note current without a new reading. */
    now?: Ms;
    /** Says when it resets in the line of the warning, where there is room for one. */
    isOneLine?: boolean;
  }
}
