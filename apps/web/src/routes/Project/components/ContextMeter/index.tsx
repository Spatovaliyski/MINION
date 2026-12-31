import type { ContextUse, ProviderId } from '@orc/contracts';
import { useTranslation } from 'react-i18next';
import { formatTokens } from 'utils/quantity';
import cssClasses from './ContextMeter.scss';

/** How full the conversation is. */
export function ContextMeter({ context: { used, window }, provider }: ContextMeter.Props) {
  const { t } = useTranslation();
  const name = provider ? t(`rail.provider.${provider}`) : t('session.agent');
  // What is missing is said in words: a number would have to be made up.
  const share = used === null || window === null ? null : Math.min(100, Math.floor((used / window) * 100));

  return (
    <div className={cssClasses.meter}>
      {share === null ? (
        <span>{used === null ? t('session.context.unreported', { provider: name }) : t('session.context.no_window', { provider: name, used: formatTokens(used) })}</span>
      ) : (
        <span className={cssClasses.share} title={t('session.context.tokens', { used: formatTokens(used!), room: formatTokens(window!) })}>
          <span className={cssClasses.long}>{t('session.context.full', { pct: share })}</span>
          <span className={cssClasses.short} aria-hidden>
            {t('session.context.full_short', { pct: share })}
          </span>
        </span>
      )}
    </div>
  );
}

export namespace ContextMeter {
  export interface Props {
    context: ContextUse;
    /** Undefined when the account of the chat is not listed. */
    provider: ProviderId | undefined;
  }
}
