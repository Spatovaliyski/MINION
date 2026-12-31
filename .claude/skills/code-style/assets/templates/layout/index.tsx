import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './__Name__.scss';

/**
 * App shell. Mount scope-wide providers here once, so every page under the
 * layout shares one read instead of repeating it.
 */
export function __Name__Layout({ header, nav, children }: __Name__Layout.Props) {
  // Pulled out once instead of duplicated in both branches below.
  const body = (
    <div className={classnames(cssClasses.body, { [cssClasses['with-nav']]: !!nav })}>
      <div className={cssClasses.content}>{children}</div>
    </div>
  );

  return (
    <div className={cssClasses.shell}>
      {header}
      {nav ? (
        <>
          {nav}
          {body}
        </>
      ) : (
        body
      )}
    </div>
  );
}

export namespace __Name__Layout {
  export interface Props {
    header?: React.ReactNode;
    nav?: React.ReactNode;
    children?: React.ReactNode;
  }
}
