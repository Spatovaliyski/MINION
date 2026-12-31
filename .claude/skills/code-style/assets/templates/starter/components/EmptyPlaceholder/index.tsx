import { Button } from '{{designSystem}}';
import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './EmptyPlaceholder.scss';

/** The one empty/error state: a message and an optional call to action. */
export function EmptyPlaceholder({ message, cta, ...rest }: EmptyPlaceholder.Props) {
  return (
    <div {...rest} className={classnames(cssClasses.wrapper, rest.className)}>
      <div className={cssClasses.description}>{message}</div>
      {cta && (
        <Button kind="success" onClick={cta.action}>
          {cta.message}
        </Button>
      )}
    </div>
  );
}

export namespace EmptyPlaceholder {
  export interface Props extends React.ComponentPropsWithoutRef<'div'> {
    message: string;
    cta?: {
      message: string;
      action: () => void | Promise<void>;
    };
  }
}
