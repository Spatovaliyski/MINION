import type { ContextUse, ProviderId } from '@orc/contracts';
import classnames from 'classnames';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { isNearlyFull, shareOf } from 'utils/contextUse';
import { formatTokens } from 'utils/quantity';
import { ContextPanel } from './components/ContextPanel';
import cssClasses from './ContextMeter.scss';

/** How full the conversation is. A press opens what fills it. The panel lies above the nearest positioned element around this. */
export function ContextMeter({ context, provider }: ContextMeter.Props) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const wrapper = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const name = provider ? t(`rail.provider.${provider}`) : t('session.agent');
  const share = shareOf(context);

  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  // What is missing is said in words: a number would have to be made up.
  if (share === null) {
    const { used } = context;
    return <p className={cssClasses.missing}>{used === null ? t('session.context.unreported', { provider: name }) : t('session.context.no_window', { provider: name, used: formatTokens(used) })}</p>;
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open || event.key !== 'Escape') return;
    // Stopped here so that it closes nothing else.
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  };

  const onBlur = ({ relatedTarget }: React.FocusEvent) => {
    // Null when the window itself loses the focus, or when a press lands on plain text.
    if (relatedTarget !== null && !wrapper.current?.contains(relatedTarget)) setOpen(false);
  };

  return (
    <div ref={wrapper} className={cssClasses.wrapper} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className={classnames(cssClasses.meter, isNearlyFull(context) && cssClasses.warn)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('session.context.meter', { pct: share })}
        onClick={() => setOpen(!open)}
      >
        <span className={cssClasses.name}>{t('session.context.name')}</span>
        <progress className={cssClasses.bar} max={100} value={share} aria-hidden />
        <span className={cssClasses.share}>{t('session.context.share', { pct: share })}</span>
      </button>
      {open && <ContextPanel context={context} share={share} providerName={name} />}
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
