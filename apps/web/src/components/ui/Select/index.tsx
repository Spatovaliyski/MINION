import classnames from 'classnames';
import { Field } from 'components/ui/Field';
import { ChevronDown } from 'lucide-react';
import type * as React from 'react';
import cssClasses from './Select.scss';

/** Whether the browser lets the page draw the select and its list. */
const IS_STYLEABLE = globalThis.CSS?.supports?.('appearance', 'base-select') === true;

/**
 * The native select, so keyboard and screen readers work as everywhere else. Where the browser
 * lets the page style it, the list looks like the menus; elsewhere the system draws the list,
 * which is already right on phones.
 */
export function Select({ label, hint, error, hideLabel, className, options, look = 'field', ...rest }: Select.Props) {
  const chosen = options.find(option => option.value === rest.value);
  return (
    <Field {...{ label, hint, error, hideLabel, className }} describedBy={rest['aria-describedby']}>
      {control => (
        <span className={cssClasses.wrapper}>
          <select {...rest} {...control} className={classnames(control.className, cssClasses.select, look === 'text' && cssClasses.text)}>
            {/* What the closed select shows, in an element of ours so that a long name can be cut
                off. Not the browser's <selectedcontent>, which is a copy that a renamed option
                doesn't reach. */}
            {IS_STYLEABLE && (
              <button type="button">
                <span className={cssClasses.chosen}>{chosen?.chosenLabel ?? chosen?.label}</span>
              </button>
            )}
            {options.map(option => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
          {/* Stands in where the browser can't style the select's own arrow. */}
          {look === 'field' && <ChevronDown className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />}
        </span>
      )}
    </Field>
  );
}

export namespace Select {
  export interface Option {
    value: string;
    label: string;
    /** What the closed select shows, where the list has room to say more. */
    chosenLabel?: string;
    disabled?: boolean;
  }
  export interface Props extends Omit<React.ComponentPropsWithRef<'select'>, 'id' | 'className' | 'children'>, Field.Shared {
    options: readonly Option[];
    /** `text` stands among other controls as words that open the list, with nothing drawn around them until they are pointed at. */
    look?: 'field' | 'text';
  }
}
