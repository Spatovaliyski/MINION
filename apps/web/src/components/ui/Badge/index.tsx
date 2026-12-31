import classnames from 'classnames';
import type * as React from 'react';
import cssClasses from './Badge.scss';

/** A short status word or count. The word carries the meaning; the colour only repeats it. */
export function Badge({ tone = 'neutral', ...rest }: Badge.Props) {
  return <span {...rest} className={classnames(cssClasses.badge, cssClasses[tone], rest.className)} />;
}

export namespace Badge {
  export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'review' | 'danger';
  export interface Props extends React.ComponentPropsWithRef<'span'> {
    tone?: Tone;
  }
}
