import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import type { LucideIcon } from 'lucide-react';
import type * as React from 'react';
import cssClasses from './EmptyPlaceholder.scss';

/**
 * The one block for "nothing here" and for "this failed": an icon, what it is about, one line and
 * at most one next step.
 */
export function EmptyPlaceholder({ icon: Icon, title, message, cta, isProblem = false, isRow = false, ...rest }: EmptyPlaceholder.Props) {
  return (
    <div {...rest} className={classnames(cssClasses.wrapper, isProblem && cssClasses.problem, isRow && cssClasses.row, rest.className)}>
      <Icon className={cssClasses.icon} size={isRow ? 16 : 20} strokeWidth={1.75} aria-hidden />
      {title && <p className={cssClasses.title}>{title}</p>}
      <p className={cssClasses.message}>{message}</p>
      {cta && (
        <Button className={cssClasses.action} size={isRow ? 'sm' : 'md'} onClick={() => void cta.action()}>
          {cta.message}
        </Button>
      )}
    </div>
  );
}

export namespace EmptyPlaceholder {
  export interface Props extends Omit<React.ComponentPropsWithoutRef<'div'>, 'title'> {
    icon: LucideIcon;
    title?: string;
    message: string;
    /** Something went wrong, so the icon is the colour of what is broken. */
    isProblem?: boolean;
    /** One line in the place of a row, such as where a group couldn't be loaded. */
    isRow?: boolean;
    cta?: {
      message: string;
      action: () => void | Promise<void>;
    };
  }
}
