import classnames from 'classnames';
import type { StatusDot } from 'components/ui/StatusDot';
import { CircleAlert, CircleCheck, CircleMinus, CircleX, LoaderCircle, type LucideIcon } from 'lucide-react';
import cssClasses from './StatusMark.scss';

const MARKS: Record<StatusDot.Tone, LucideIcon> = { ok: CircleCheck, busy: LoaderCircle, off: CircleMinus, warn: CircleAlert, danger: CircleX };

/** How an account or the computer is, as an icon in its colour, with its word beside it or for a screen reader and a tooltip only. */
export function StatusMark({ tone, label, isIconOnly = false }: StatusMark.Props) {
  const Icon = MARKS[tone];
  return (
    <span className={classnames(cssClasses.mark, cssClasses[tone], isIconOnly && cssClasses.iconOnly)} title={isIconOnly ? label : undefined}>
      <Icon className={cssClasses.icon} size={14} strokeWidth={2} aria-hidden />
      <span className={isIconOnly ? cssClasses.hidden : undefined}>{label}</span>
    </span>
  );
}

export namespace StatusMark {
  export interface Props {
    tone: StatusDot.Tone;
    label: string;
    isIconOnly?: boolean;
  }
}
