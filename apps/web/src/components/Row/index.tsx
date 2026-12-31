import classnames from 'classnames';
import type * as React from 'react';
import cssClasses from './Row.scss';

/**
 * One thing in a `Group`: what it is at the left, what sets or does it at the right. Where both don't
 * fit beside each other, the control goes below.
 */
export function Row({ label, hint, htmlFor, hintId, className, children }: Row.Props) {
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div className={classnames(cssClasses.row, className)}>
      <div className={cssClasses.about}>
        <Label className={cssClasses.label} htmlFor={htmlFor}>
          {label}
        </Label>
        {hint && (
          <span id={hintId} className={cssClasses.hint}>
            {hint}
          </span>
        )}
      </div>
      {children && <div className={cssClasses.control}>{children}</div>}
    </div>
  );
}

export namespace Row {
  export interface Props {
    label: React.ReactNode;
    hint?: React.ReactNode;
    /** The id of the field at the right, so that the label names it. */
    htmlFor?: string;
    /** For a control that the hint describes. */
    hintId?: string;
    className?: string;
    children?: React.ReactNode;
  }
}
