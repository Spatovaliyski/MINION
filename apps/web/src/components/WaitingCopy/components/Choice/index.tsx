import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import cssClasses from './Choice.scss';

/** One way out for a copy that waits here: when it is the right one, and the button that opens its question. */
export function Choice({ hint, action, label, isDanger = false, onClick }: Choice.Props) {
  return (
    <div className={classnames(cssClasses.choice, isDanger && cssClasses.danger)}>
      <p>{hint}</p>
      <Button size="sm" kind={isDanger ? 'danger' : undefined} aria-label={label} onClick={onClick}>
        {action}
      </Button>
    </div>
  );
}

export namespace Choice {
  export interface Props {
    hint: string;
    action: string;
    /** What the button is called where several have the same words. */
    label?: string;
    /** Something is lost with it, so it stands apart from the others. */
    isDanger?: boolean;
    onClick: () => void;
  }
}
