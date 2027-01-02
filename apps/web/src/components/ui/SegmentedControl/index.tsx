import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './SegmentedControl.scss';

/** One choice among a few. Native radios, so arrow keys and focus work as expected. */
export function SegmentedControl<T extends string>({ label, options, value, onChange, disabled, isFolding = false, className }: SegmentedControl.Props<T>) {
  const name = React.useId();
  return (
    <fieldset className={classnames(cssClasses.wrapper, isFolding && cssClasses.folding, className)} disabled={disabled}>
      <legend className={cssClasses.legend}>{label}</legend>
      {options.map(option => (
        <label key={option.value} className={cssClasses.option} title={isFolding ? option.label : undefined}>
          <input
            className={cssClasses.input}
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span className={cssClasses.text}>
            {option.icon}
            <span className={cssClasses.label}>{option.label}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export namespace SegmentedControl {
  export interface Props<T extends string> {
    /** Names the group for screen readers. Not shown. */
    label: string;
    options: readonly { value: T; label: string; icon?: React.ReactNode }[];
    value: T;
    onChange: (value: T) => void;
    disabled?: boolean;
    /** With icons: where the container around it is narrow, only the chosen one has its name. */
    isFolding?: boolean;
    className?: string;
  }
}
