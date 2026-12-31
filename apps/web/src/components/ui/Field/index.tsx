import classnames from 'classnames';
import { CircleX } from 'lucide-react';
import * as React from 'react';
import cssClasses from './Field.scss';

/**
 * Label around one form control, with one line below it: the hint, or the error in its place.
 * Wired for screen readers. Used by TextField, TextArea and Select; use those rather than this.
 */
export function Field({ label, labelNote, hint, error, hideLabel, beside, className, describedBy, children }: Field.Props) {
  const id = React.useId();
  const noteId = hint || error ? `${id}-note` : undefined;
  const labelNoteId = labelNote ? `${id}-about` : undefined;
  const name = (
    <label htmlFor={id} className={hideLabel ? cssClasses.hidden : cssClasses.label}>
      {label}
    </label>
  );

  const control = children({
    id,
    className: classnames(cssClasses.control, error && cssClasses.invalid),
    'aria-describedby': [describedBy, labelNoteId, noteId].filter(Boolean).join(' ') || undefined,
    'aria-invalid': error ? true : undefined,
  });

  return (
    <div className={classnames(cssClasses.field, className)}>
      {/* The note is beside the label and not in it, so that the field keeps its short name. */}
      {labelNote ? (
        <span className={cssClasses.heading}>
          {name}
          <span id={labelNoteId} className={cssClasses.note}>
            {labelNote}
          </span>
        </span>
      ) : (
        name
      )}
      {beside ? (
        <span className={cssClasses.line}>
          {control}
          {beside}
        </span>
      ) : (
        control
      )}
      {noteId && (
        <div id={noteId} className={error ? cssClasses.error : cssClasses.hint}>
          {/* An icon too: a colour alone doesn't say that something is wrong. */}
          {error && <CircleX size={14} aria-hidden />}
          {error || hint}
        </div>
      )}
    </div>
  );
}

export namespace Field {
  /** What every field takes besides its control's own attributes. */
  export interface Shared {
    label: string;
    /** A word or two beside the label, such as that the field can stay empty. */
    labelNote?: string;
    hint?: string;
    error?: string;
    /** Keeps the label for screen readers only. */
    hideLabel?: boolean;
    /** A button on the line of the control, such as one that fills it in. */
    beside?: React.ReactNode;
    /** Applies to the wrapper, for placement. */
    className?: string;
  }
  export interface Props extends Shared {
    /** What else describes the control, such as words beside it. Its own line follows. */
    describedBy?: string | undefined;
    children: (control: {
      id: string;
      className: string;
      'aria-describedby': string | undefined;
      'aria-invalid': true | undefined;
    }) => React.ReactNode;
  }
}
