import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './Tooltip.scss';

/**
 * A short explanation on hover or focus of one control, also announced as its description.
 * Touch screens have no hover, so never put anything essential only here.
 */
export function Tooltip({ text, children, side = 'top' }: Tooltip.Props) {
  const id = React.useId();
  const [shown, setShown] = React.useState(false);

  return (
    <span
      className={cssClasses.wrapper}
      onPointerEnter={() => setShown(true)}
      onPointerLeave={() => setShown(false)}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !shown) return;
        event.preventDefault();
        event.stopPropagation();
        setShown(false);
      }}
    >
      {React.cloneElement(children, { 'aria-describedby': id })}
      <span id={id} role="tooltip" className={classnames(cssClasses.tooltip, cssClasses[side])} hidden={!shown}>
        {text}
      </span>
    </span>
  );
}

export namespace Tooltip {
  export interface Props {
    text: string;
    /** One focusable element. */
    children: React.ReactElement<{ 'aria-describedby'?: string }>;
    side?: 'top' | 'bottom';
  }
}
