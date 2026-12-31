import classnames from 'classnames';
import type * as React from 'react';
import cssClasses from './Card.scss';

/** A bordered surface that groups one thing. */
export function Card({ ...rest }: Card.Props) {
  return <div {...rest} className={classnames(cssClasses.card, rest.className)} />;
}

export namespace Card {
  export type Props = React.ComponentPropsWithRef<'div'>;
}
