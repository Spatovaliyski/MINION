import classnames from 'classnames';
import type * as React from 'react';
import cssClasses from './Page.scss';

/** The body of a page that is a list of sections: it takes the width there is, lined up with the header. */
export function Page({ className, ...rest }: Page.Props) {
  return <div {...rest} className={classnames(cssClasses.page, className)} />;
}

export namespace Page {
  export type Props = React.ComponentPropsWithRef<'div'>;
}
