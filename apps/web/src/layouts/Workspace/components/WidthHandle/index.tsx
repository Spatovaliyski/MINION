import classnames from 'classnames';
import { useStoredText } from 'hooks/useStoredText';
import { useWindowWidth } from 'hooks/useWindowWidth';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { PANEL_MIN, readWidth, shownWidth, widestPanel } from 'utils/panelWidth';
import cssClasses from './WidthHandle.scss';

const WIDTH_KEY = 'minion.side-panel-width';
/** For one press of an arrow key. */
const STEP = 20;

/**
 * The left edge of the side panel, to drag. It gives its width to the element it is in, and keeps the one that was chosen, also
 * while the window has less room. While it is dragged only this part is drawn again, not the page and the panel.
 */
export function WidthHandle({ isSidebarSmall }: WidthHandle.Props) {
  const { t } = useTranslation();
  const ref = React.useRef<HTMLDivElement>(null);
  const [stored, store] = useStoredText(WIDTH_KEY);
  const widest = widestPanel(useWindowWidth(), isSidebarSmall);
  const [dragged, setDragged] = React.useState<number | null>(null);
  const start = React.useRef<{ x: number; width: number } | null>(null);
  const width = shownWidth(dragged ?? readWidth(stored), widest);

  // Through the element, because the page's CSP refuses `style` attributes.
  React.useLayoutEffect(() => {
    ref.current!.parentElement!.style.width = `${width}px`;
  }, [width]);

  const end = (isKept: boolean) => {
    // A press alone changes nothing, so that a double click doesn't store the width it is about to give up.
    if (isKept && dragged !== null) store(String(width));
    start.current = null;
    setDragged(null);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const next = { ArrowLeft: width + STEP, ArrowRight: width - STEP, Home: PANEL_MIN, End: widest }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    store(String(shownWidth(next, widest)));
  };

  return (
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      className={classnames(cssClasses.handle, dragged !== null && cssClasses.dragging)}
      aria-label={t('sidePanel.width')}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={PANEL_MIN}
      aria-valuemax={widest}
      title={t('sidePanel.width_hint')}
      // Or the drag would select the text it goes over.
      onMouseDown={event => event.preventDefault()}
      onPointerDown={event => {
        if (event.button !== 0) return;
        // It goes on outside of the window, too.
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width };
      }}
      onPointerMove={event => {
        if (start.current && (dragged !== null || event.clientX !== start.current.x)) setDragged(shownWidth(start.current.width + start.current.x - event.clientX, widest));
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
      onDoubleClick={() => store(null)}
      onKeyDown={onKeyDown}
    />
  );
}

export namespace WidthHandle {
  export interface Props {
    /** It leaves the page and the panel more room. */
    isSidebarSmall: boolean;
  }
}
