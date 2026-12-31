import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './Switch.scss';

/** An on/off setting that takes effect at once. */
export function Switch({ label, hint, isWarning = false, isLabelFirst = false, hideLabel = false, id, describedBy, checked, onChange, disabled }: Switch.Props) {
  const hintId = React.useId();
  return (
    <label className={classnames(cssClasses.wrapper, { [cssClasses['label-first'] as string]: isLabelFirst, [cssClasses.bare as string]: hideLabel })}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className={cssClasses.input}
        checked={checked}
        disabled={disabled}
        // Not a hidden text: a label outside, which toggles it too, would then count its words twice.
        aria-label={hideLabel ? label : undefined}
        aria-describedby={describedBy ?? (hint && !hideLabel ? hintId : undefined)}
        onChange={event => onChange(event.target.checked)}
      />
      {!hideLabel && (
        <span>
          <span className={cssClasses.label}>{label}</span>
          {/* Not part of the name, which stays short for a screen reader. */}
          {hint && (
            <small id={hintId} className={classnames(cssClasses.hint, { [cssClasses.warning as string]: isWarning })} aria-hidden>
              {hint}
            </small>
          )}
        </span>
      )}
    </label>
  );
}

export namespace Switch {
  export interface Props {
    label: string;
    /** What it does now, or what that costs. Not shown where the label is hidden: what is around it says it. */
    hint?: string;
    /** The hint is something to think about first. */
    isWarning?: boolean;
    /** The switch ends the line, such as at the end of a page's header. */
    isLabelFirst?: boolean;
    /** Only the switch is shown, such as at the end of a `Row` that names it. A screen reader still hears the label. */
    hideLabel?: boolean;
    /** For a label that stands elsewhere, so that a press on it toggles the switch. */
    id?: string;
    /** The id of a text elsewhere that says what `hint` would. */
    describedBy?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
  }
}
