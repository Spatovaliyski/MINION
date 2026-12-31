import { Field } from 'components/ui/Field';
import type * as React from 'react';

/** A one-line input with its label. */
export function TextField({ label, labelNote, hint, error, hideLabel, beside, className, ...rest }: TextField.Props) {
  return (
    <Field {...{ label, labelNote, hint, error, hideLabel, beside, className }} describedBy={rest['aria-describedby']}>
      {control => <input type="text" {...rest} {...control} />}
    </Field>
  );
}

export namespace TextField {
  export interface Props extends Omit<React.ComponentPropsWithRef<'input'>, 'id' | 'className'>, Field.Shared {}
}
