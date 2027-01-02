import classnames from 'classnames';
import { IconButton } from 'components/ui/IconButton';
import { useExit } from 'hooks/useExit';
import { X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './Dialog.scss';

/** An editor hides its inside from the page, which then only names the box around it. */
const focused = (): Element | null => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
};

/** When the dialog that is being removed was opened, for one that takes its place in the same step. */
let handOver: number | null = null;

/**
 * One dialog that replaces another, such as a panel whose content has loaded, carries on with the
 * way in where the other one was, in place of starting over.
 */
const takeOver = (dialog: HTMLDialogElement, since: number) => {
  for (const animation of dialog.getAnimations?.({ subtree: true }) ?? []) {
    if ((animation.effect as KeyframeEffect).target === dialog) animation.currentTime = performance.now() - since;
  }
};

/** A dialog on its way out keeps its last look: whoever closed it has often dropped what it showed. */
const Freeze = React.memo(
  ({ children }: { isFrozen: boolean; children: React.ReactNode }) => children,
  (_, next) => next.isFrozen,
);

/**
 * A modal dialog or side drawer on the native <dialog>, which traps focus and makes the
 * page behind it inert. Focus returns to where it was on close. An element inside with
 * `data-autofocus` gets focus first; otherwise the close button does.
 */
export function Dialog({ open, onExited, ...rest }: Dialog.Props) {
  // Stays mounted after `open` turns false, until it has left the screen.
  const [isMounted, setIsMounted] = React.useState(open);
  // Adjusted during render, so that opening takes no second pass.
  if (open && !isMounted) setIsMounted(true);
  if (!isMounted) return null;
  return (
    <Modal
      {...rest}
      open={open}
      onExited={() => {
        setIsMounted(false);
        onExited?.();
      }}
    />
  );
}

// Mounted only while on screen, so closed content runs no hooks and keeps no state.
function Modal({ open, title, onClose, onExited, children, actions, placement = 'center', className }: Dialog.Props & { onExited: () => void }) {
  const { t } = useTranslation();
  const titleId = React.useId();
  const ref = React.useRef<HTMLDialogElement>(null);
  // Our own close() must not be reported as the user closing it.
  const isClosing = React.useRef(false);
  const pressedBackdrop = React.useRef(true);
  const openedAt = React.useRef(0);

  // Declared before the next effect, so that on removal it still finds the dialog open.
  React.useLayoutEffect(() => {
    const dialog = ref.current!;
    return () => {
      if (!dialog.open) return;
      handOver = openedAt.current;
      queueMicrotask(() => {
        handOver = null;
      });
    };
  }, []);

  React.useLayoutEffect(() => {
    if (!open) return;
    const dialog = ref.current!;
    const opener = focused();
    isClosing.current = false;
    dialog.showModal();
    openedAt.current = handOver ?? performance.now();
    if (handOver !== null) takeOver(dialog, handOver);
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      isClosing.current = true;
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);

  useExit(ref, !open, onExited);

  return (
    <dialog
      ref={ref}
      className={classnames(cssClasses.dialog, cssClasses[placement], className)}
      aria-labelledby={titleId}
      inert={!open}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      // Some browsers close anyway on a second Escape, so follow the element's state.
      onClose={event => {
        if (event.target === event.currentTarget && !isClosing.current && !ref.current?.open) onClose();
      }}
      onPointerDown={event => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={event => {
        // A drag that starts inside and ends outside must not close the dialog.
        if (event.target === event.currentTarget && pressedBackdrop.current) onClose();
        pressedBackdrop.current = true;
      }}
    >
      <Freeze isFrozen={!open}>
        <div className={cssClasses.panel}>
          <div className={cssClasses.header}>
            <h2 id={titleId} className={cssClasses.title}>
              {title}
            </h2>
            <IconButton label={t('common.close')} icon={<X size={16} strokeWidth={1.75} />} onClick={onClose} />
          </div>
          <div className={cssClasses.body}>{children}</div>
          {actions && <div className={cssClasses.actions}>{actions}</div>}
        </div>
      </Freeze>
    </dialog>
  );
}

export namespace Dialog {
  export interface Props {
    open: boolean;
    title: string;
    /** Escape, the close button and a press on the backdrop all end here. */
    onClose: () => void;
    /** It has left the screen after `open` turned false. */
    onExited?: () => void;
    children?: React.ReactNode;
    actions?: React.ReactNode;
    /** `left` and `right` are full-height drawers; `right-wide` is for task details; `large` is wide, for a form in columns; `full` is the whole window without a frame, for what stands alone on a dark ground. */
    placement?: 'center' | 'left' | 'right' | 'right-wide' | 'large' | 'full';
    className?: string;
  }
}
