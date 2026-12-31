import classnames from 'classnames';
import type * as React from 'react';
import cssClasses from './IconButton.scss';

/** A square button that is only an icon, so `label` is its name and its hover title. */
export function IconButton({ label, icon, kind = 'ghost', ...rest }: IconButton.Props) {
  return (
    <button
      type="button"
      title={label}
      {...rest}
      aria-label={label}
      className={classnames(cssClasses.button, cssClasses[kind], rest.className)}
    >
      {icon}
    </button>
  );
}

export namespace IconButton {
  /** `stop` is the dark square that ends a running turn. */
  export type Kind = 'ghost' | 'secondary' | 'primary' | 'stop';
  export interface Props extends Omit<React.ComponentPropsWithRef<'button'>, 'children'> {
    label: string;
    icon: React.ReactNode;
    kind?: Kind;
  }
}
