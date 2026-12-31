import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './Group.scss';

/**
 * Things that belong together: a heading, and one card that holds them, with a line between each and
 * no box around any. The card adds no room of its own, a `Row` brings it.
 */
export function Group({ title, description, actions, titleId, titleRef, className, children }: Group.Props) {
  const ownId = React.useId();
  const id = titleId ?? ownId;
  return (
    <section className={classnames(cssClasses.group, className)} aria-labelledby={title ? id : undefined}>
      {(title || description || actions) && (
        <div className={cssClasses.header}>
          <div className={cssClasses.about}>
            {title && (
              // Focusable only where something jumps to it.
              <h2 id={id} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={cssClasses.title}>
                {title}
              </h2>
            )}
            {description && <p className={cssClasses.description}>{description}</p>}
          </div>
          {actions && <div className={cssClasses.actions}>{actions}</div>}
        </div>
      )}
      <div className={cssClasses.card}>{children}</div>
    </section>
  );
}

export namespace Group {
  export interface Props {
    /** Text, or a logo and text. */
    title?: React.ReactNode;
    /** A sentence or two below the title. Text only, it is a paragraph. */
    description?: React.ReactNode;
    /** What can be done with the group as a whole. */
    actions?: React.ReactNode;
    /** For an address that points at the group, or a control that is described by its title. */
    titleId?: string;
    /** To bring the title into view; it can then take the focus. */
    titleRef?: React.Ref<HTMLHeadingElement>;
    className?: string;
    children?: React.ReactNode;
  }
}
