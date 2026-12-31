import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import cssClasses from './Step.scss';

/**
 * One step of the setup: its question, and at the foot a line, Back and the one main button. With
 * a `heading` it stands alone in the middle, on the first start. Without, the page's header names
 * it and it starts at the page edge.
 */
export function Step({ heading, isMoved = false, back, isBackDisabled = false, note, action, children }: Step.Props) {
  const { t } = useTranslation();
  const ref = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();

  // The button that was pressed is gone with the step before. Not on the first step of a page.
  React.useEffect(() => {
    if (isMoved) focusIfLost(ref.current);
  }, []);

  return (
    <div ref={ref} tabIndex={-1} className={classnames(cssClasses.step, heading && cssClasses.alone)} role="group" aria-labelledby={heading ? titleId : undefined}>
      <div className={cssClasses.body}>
        {heading && (
          <div className={cssClasses.heading}>
            <h1 id={titleId} className={cssClasses.title}>
              {heading.title}
            </h1>
            <p className={cssClasses.text}>{heading.text}</p>
          </div>
        )}
        {children}
      </div>
      <div className={cssClasses.foot}>
        <div className={cssClasses.bar}>
          <p className={cssClasses.note}>{note}</p>
          {back && (
            <Button size="lg" kind="ghost" disabled={isBackDisabled} onClick={back}>
              {t('setup.back')}
            </Button>
          )}
          {action}
        </div>
      </div>
    </div>
  );
}

export namespace Step {
  export interface Heading {
    title: string;
    text: string;
  }
  export interface Props {
    heading?: Heading;
    /** It took the place of another step. */
    isMoved?: boolean;
    back?: () => void;
    isBackDisabled?: boolean;
    note?: React.ReactNode;
    /** The main button, `size="lg"`. */
    action?: React.ReactNode;
    children?: React.ReactNode;
  }
}
