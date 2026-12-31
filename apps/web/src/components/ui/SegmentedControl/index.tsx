import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './SegmentedControl.scss';

/** One choice among a few. Native radios, so arrow keys and focus work as expected. */
export function SegmentedControl<T extends string>({ label, options, value, onChange, disabled, className }: SegmentedControl.Props<T>) {
  const name = React.useId();
  return (
    <fieldset className={classnames(cssClasses.wrapper, className)} disabled={disabled}>
      <legend className={cssClasses.legend}>{label}</legend>
      {options.map(option => (
        <label key={option.value} className={cssClasses.option}>
          <input
            className={cssClasses.input}
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span className={cssClasses.text}>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export namespace SegmentedControl {
  export interface Props<T extends string> {
    /** Names the group for screen readers. Not shown. */
    label: string;
    options: readonly { value: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
    disabled?: boolean;
    className?: string;
  }
}
