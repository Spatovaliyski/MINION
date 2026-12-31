import classnames from 'classnames';
import cssClasses from './Spinner.scss';

/** Work of unknown length. Give a `label` when nothing beside it says what is happening. */
export function Spinner({ size = 'md', label }: Spinner.Props) {
  return (
    <span
      className={classnames(cssClasses.spinner, cssClasses[size])}
      role={label ? 'status' : undefined}
      aria-hidden={label ? undefined : true}
    >
      {label && <span className={cssClasses.label}>{label}</span>}
    </span>
  );
}

export namespace Spinner {
  export interface Props {
    size?: 'sm' | 'md';
    label?: string;
  }
}
