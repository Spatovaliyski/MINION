import { useTranslation } from 'react-i18next';
import cssClasses from './Meter.scss';

/** How much of something of a computer is in use: in words, and as a bar. */
export function Meter({ label, pct, text }: Meter.Props) {
  const { t } = useTranslation();
  const value = Math.round(Math.min(100, Math.max(0, pct)));
  return (
    <div className={cssClasses.meter}>
      <div className={cssClasses.line}>
        <span>{label}</span>
        <span className={cssClasses.value}>{text ?? t('rail.percent', { pct: value })}</span>
      </div>
      <progress className={cssClasses.bar} aria-label={label} max={100} value={value} />
    </div>
  );
}

export namespace Meter {
  export interface Props {
    label: string;
    /** What is taken. */
    pct: number;
    /** In place of the percent. */
    text?: string;
  }
}
