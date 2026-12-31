import classnames from 'classnames';
import cssClasses from './Skeleton.scss';

/** A placeholder shape while loading. Size it further with `className` in the page's SCSS. */
export function Skeleton({ shape = 'text', className }: Skeleton.Props) {
  if (shape === 'row') return <Row className={className} />;
  return <span className={classnames(cssClasses.skeleton, cssClasses[shape], className)} aria-hidden />;
}

// As high as a row of a group, with its tile and two lines, so nothing jumps when it arrives.
function Row({ className }: Pick<Skeleton.Props, 'className'>) {
  return (
    <span className={classnames(cssClasses.row, className)} aria-hidden>
      <span className={classnames(cssClasses.skeleton, cssClasses.tile)} />
      <span className={cssClasses.lines}>
        <span className={classnames(cssClasses.skeleton, cssClasses.name)} />
        <span className={classnames(cssClasses.skeleton, cssClasses.detail)} />
      </span>
    </span>
  );
}

export namespace Skeleton {
  export interface Props {
    shape?: 'text' | 'title' | 'block' | 'circle' | 'row';
    className?: string;
  }
}
