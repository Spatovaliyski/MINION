import { COVERS_MAP } from 'components/ProjectGraph/overlays';
import { IconButton } from 'components/ui/IconButton';
import { X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './SidePanel.scss';

/**
 * A panel over the right side of the map, or over its lower half on a phone. The map stays
 * usable beside it, so unlike a dialog it doesn't trap the keyboard.
 */
export function SidePanel({ title, kicker, takesFocus = false, closeLabel, closeIcon, onClose, children }: SidePanel.Props) {
  const { t } = useTranslation();
  const titleId = React.useId();
  const heading = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    const at = document.activeElement;
    // Someone on the map goes on there. Otherwise the reader follows to what they chose, also
    // when the link they used is gone.
    const isLost = at === null || at === document.body;
    if (isLost || (takesFocus && !at.closest('[role="application"]'))) heading.current!.focus({ preventScroll: true });
  }, [takesFocus, title]);

  return (
    <section
      className={cssClasses.panel}
      {...COVERS_MAP}
      aria-labelledby={titleId}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header className={cssClasses.header}>
        <div className={cssClasses.names}>
          {kicker}
          <h3 id={titleId} ref={heading} tabIndex={-1} className={cssClasses.title}>
            {title}
          </h3>
        </div>
        <IconButton label={closeLabel ?? t('common.close')} icon={closeIcon ?? <X size={18} strokeWidth={1.75} />} onClick={onClose} />
      </header>
      <div className={cssClasses.body}>{children}</div>
    </section>
  );
}

export namespace SidePanel {
  export interface Props {
    title: string;
    /** Above the title, for what kind of thing this is. */
    kicker?: React.ReactNode;
    /** Moves the keyboard to the title when it changes, unless it is on the map. */
    takesFocus?: boolean;
    closeLabel?: string;
    closeIcon?: React.ReactNode;
    onClose: () => void;
    children: React.ReactNode;
  }
}
