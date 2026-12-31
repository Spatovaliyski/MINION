import classnames from 'classnames';
import cssClasses from './StatusDot.scss';

/** A coloured state dot. `label` says the state in words, shown or for screen readers only. */
export function StatusDot({ tone, label, showLabel = false }: StatusDot.Props) {
  return (
    <span className={cssClasses.wrapper}>
      <span className={classnames(cssClasses.dot, cssClasses[tone])} aria-hidden />
      <span className={showLabel ? undefined : cssClasses.hidden}>{label}</span>
    </span>
  );
}

export namespace StatusDot {
  export type Tone = 'ok' | 'busy' | 'warn' | 'danger' | 'off';
  export interface Props {
    tone: Tone;
    label: string;
    showLabel?: boolean;
  }
}
