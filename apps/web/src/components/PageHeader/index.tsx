import type * as React from 'react';
import cssClasses from './PageHeader.scss';

/**
 * What a page is, at its top: the page's only `h1`, a line about it and what can be done with all of
 * it. It has no room at its sides, so that it starts where the content below it starts.
 */
export function PageHeader({ title, description, actions }: PageHeader.Props) {
  return (
    <header className={cssClasses.header}>
      <div className={cssClasses.about}>
        <h1 className={cssClasses.title}>{title}</h1>
        {description && <p className={cssClasses.description}>{description}</p>}
      </div>
      {actions && <div className={cssClasses.actions}>{actions}</div>}
    </header>
  );
}

export namespace PageHeader {
  export interface Props {
    title: string;
    /** A line below the title. Text only, it is a paragraph. */
    description?: React.ReactNode;
    actions?: React.ReactNode;
  }
}
