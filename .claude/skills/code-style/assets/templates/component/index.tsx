import { Button } from '{{designSystem}}';
import * as React from 'react';
import cssClasses from './__Name__.scss';

/**
 * <One line: what this renders and when to use it rather than a neighbour.>
 */
export function __Name__({ title, primary, secondary }: __Name__.Props) {
  return (
    <div className={cssClasses.wrapper}>
      <div className={cssClasses.title}>{title}</div>
      {secondary && (
        <Button
          kind="tertiary"
          disabled={secondary.disabled}
          onClick={() => secondary.action()}
        >
          {secondary.label}
        </Button>
      )}
      <Button
        kind="success"
        disabled={primary.disabled}
        onClick={() => primary.action()}
      >
        {primary.label}
      </Button>
    </div>
  );
}

export namespace __Name__ {
  // An action's behaviour, text and state travel together.
  export interface Action {
    action: () => void | Promise<void>;
    label: string;
    disabled?: boolean;
  }
  export interface Props {
    title: string;
    primary: Action;
    secondary?: Action;
  }
}
