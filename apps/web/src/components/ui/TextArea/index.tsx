import { Field } from 'components/ui/Field';
import type * as React from 'react';

/** A multi-line input with its label. */
export function TextArea({ label, hint, error, hideLabel, className, ...rest }: TextArea.Props) {
  return (
    <Field {...{ label, hint, error, hideLabel, className }} describedBy={rest['aria-describedby']}>
      {control => <textarea rows={3} {...rest} {...control} />}
    </Field>
  );
}

export namespace TextArea {
  export interface Props extends Omit<React.ComponentPropsWithRef<'textarea'>, 'id' | 'className'>, Field.Shared {}
}
