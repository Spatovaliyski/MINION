import type { Ms } from '@orc/contracts';
import { useNow } from 'hooks/useNow';
import { formatElapsed, formatMinutes } from 'utils/quantity';
import cssClasses from './Elapsed.scss';

/** A running clock. Not a live region: a screen reader would read out every second. */
export function Elapsed({ since, label, inMinutes = false }: Elapsed.Props) {
  const now = useNow(1000);
  return (
    <span className={cssClasses.time}>
      <span className={cssClasses.label}>{label} </span>
      {(inMinutes ? formatMinutes : formatElapsed)(now - since)}
    </span>
  );
}

export namespace Elapsed {
  export interface Props {
    since: Ms;
    /** For screen readers, before the time. */
    label: string;
    /** Whole minutes in place of a clock. */
    inMinutes?: boolean;
  }
}
