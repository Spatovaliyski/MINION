import classnames from 'classnames';
import { Spinner } from 'components/ui/Spinner';
import type * as React from 'react';
import cssClasses from './Button.scss';

/** An action with a visible label. For an icon alone use IconButton. */
export function Button({ kind = 'secondary', size = 'md', loading = false, icon, children, ...rest }: Button.Props) {
  return (
    <button
      type="button"
      {...rest}
      className={classnames(cssClasses.button, cssClasses[kind], cssClasses[size], rest.className)}
      disabled={rest.disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <Spinner size="sm" /> : icon}
      {children}
    </button>
  );
}

/** A link to another site that looks like a button, such as where a missing program comes from. */
export function ButtonLink({ kind = 'secondary', size = 'md', className, ...rest }: Button.LinkProps) {
  return <a target="_blank" rel="noopener noreferrer" {...rest} className={classnames(cssClasses.button, cssClasses[kind], cssClasses[size], className)} />;
}

export namespace Button {
  /** `decision` is the orange one, only for the decision a task waits for. */
  export type Kind = 'primary' | 'secondary' | 'ghost' | 'danger' | 'decision';
  export type Size = 'sm' | 'md' | 'lg';
  export interface LinkProps extends React.ComponentPropsWithRef<'a'> {
    kind?: Kind;
    size?: Size;
  }
  export interface Props extends React.ComponentPropsWithRef<'button'> {
    kind?: Kind;
    /** `lg` is for the steps of the setup. */
    size?: Size;
    /** Disables the button and shows a spinner in place of the icon. */
    loading?: boolean;
    icon?: React.ReactNode;
  }
}
