import classnames from 'classnames';
import { Dialog } from 'components/ui/Dialog';
import { IconButton } from 'components/ui/IconButton';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './PictureViewer.scss';

/** What a press makes a picture larger by, where its own size isn't larger still. */
const ZOOM = 2;
/** A hand that moves less has pressed, and not dragged. */
const DRAG_PX = 4;

/**
 * One picture alone over the dimmed page, as large as fits. A press on it zooms in at that spot, and a press beside it
 * closes. The arrows, also those of the keyboard, lead to the others that came with it.
 */
export function PictureViewer({ items, shownId, onShow, onClose, onMissing }: PictureViewer.Props) {
  const { t } = useTranslation();
  const at = items.findIndex(({ id }) => id === shownId);
  const item = items[at];
  // After the last comes the first, so no arrow ever goes away under the hand.
  const go = (step: 1 | -1) => onShow(items[(at + step + items.length) % items.length]!.id);

  return (
    <Dialog open={item !== undefined} title={item?.title ?? ''} placement="full" onClose={onClose}>
      {item && <Stage key={item.id} {...item} onGo={items.length > 1 ? go : undefined} onClose={onClose} onMissing={onMissing && (() => onMissing(item.id))} />}
      {items.length > 1 && (
        <>
          <p className={cssClasses.position} role="status">
            {t('common.pictures.position', { number: at + 1, count: items.length })}
          </p>
          <IconButton className={cssClasses.previous} label={t('common.pictures.previous')} icon={<ChevronLeft size={20} strokeWidth={1.75} aria-hidden />} onClick={() => go(-1)} />
          <IconButton className={cssClasses.next} label={t('common.pictures.next')} icon={<ChevronRight size={20} strokeWidth={1.75} aria-hidden />} onClick={() => go(1)} />
        </>
      )}
    </Dialog>
  );
}

// One for each picture, so that the next one begins unzoomed.
function Stage({ sources, title, hint, onGo, onClose, onMissing }: Stage.Props) {
  const { t } = useTranslation();
  const stage = React.useRef<HTMLDivElement>(null);
  /** The spot that was pressed: where in the window, and how far into the picture. */
  const spot = React.useRef<{ button: HTMLElement; x: number; y: number; across: number; down: number } | null>(null);
  /** Where the hand was last. */
  const hand = React.useRef({ x: 0, y: 0 });
  const hasDragged = React.useRef(false);
  const [zoomed, setZoomed] = React.useState<{ src: string; width: number } | null>(null);

  // The pressed spot stays under the pointer.
  React.useLayoutEffect(() => {
    if (!spot.current) return;
    const { button, x, y, across, down } = spot.current;
    const { left, top, width, height } = button.getBoundingClientRect();
    stage.current!.scrollLeft += left + across * width - x;
    stage.current!.scrollTop += top + down * height - y;
  }, [zoomed]);

  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    // Zoomed in, the arrows move the picture. On its way out, it takes no more keys.
    if (!onGo || zoomed || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !stage.current?.closest('dialog')?.open) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onGo(event.key === 'ArrowLeft' ? -1 : 1);
  });
  // On the document, because the focus can be on the button that closes it.
  React.useEffect(() => {
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const toggle = (src: string, { currentTarget: button, clientX, clientY, detail }: React.MouseEvent<HTMLButtonElement>) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    // The keyboard presses no spot, so it takes the middle.
    const x = detail === 0 ? left + width / 2 : clientX;
    const y = detail === 0 ? top + height / 2 : clientY;
    spot.current = { button, x, y, across: width && (x - left) / width, down: height && (y - top) / height };
    setZoomed(zoomed?.src === src ? null : { src, width: Math.round(Math.max(width * ZOOM, button.querySelector('img')!.naturalWidth)) });
  };

  return (
    // The keyboard has Escape and the close button for what a press beside the pictures does.
    <div
      ref={stage}
      className={cssClasses.stage}
      onPointerDown={({ clientX, clientY }) => {
        hasDragged.current = false;
        hand.current = { x: clientX, y: clientY };
      }}
      onPointerMove={({ pointerType, buttons, clientX, clientY, currentTarget }) => {
        // A finger scrolls by itself.
        if (pointerType !== 'mouse' || buttons !== 1 || !zoomed) return;
        // Not `movementX`, which counts in other pixels where the display is scaled.
        const { x, y } = hand.current;
        if (!hasDragged.current && Math.hypot(clientX - x, clientY - y) < DRAG_PX) return;
        hasDragged.current = true;
        hand.current = { x: clientX, y: clientY };
        currentTarget.scrollBy(x - clientX, y - clientY);
      }}
      onClickCapture={event => {
        if (hasDragged.current) event.stopPropagation();
        hasDragged.current = false;
      }}
      onClick={({ target }) => {
        if (!(target as Element).closest('button, p')) onClose();
      }}
    >
      <div className={cssClasses.pictures}>
        {hint && <p className={cssClasses.hint}>{hint}</p>}
        {sources.map(src => {
          const isZoomed = zoomed?.src === src;
          return (
            <button key={src} type="button" className={classnames(cssClasses.picture, isZoomed && cssClasses.zoomed)} aria-label={t(isZoomed ? 'common.pictures.zoom_out' : 'common.pictures.zoom_in', { name: title })} onClick={event => toggle(src, event)}>
              <img src={src} alt={title} width={isZoomed ? zoomed.width : undefined} draggable={false} onError={onMissing} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

namespace Stage {
  export interface Props extends Omit<PictureViewer.Item, 'id'> {
    /** To the next or the previous one, where there are others. */
    onGo: ((step: 1 | -1) => void) | undefined;
    onClose: () => void;
    onMissing: (() => void) | undefined;
  }
}

export namespace PictureViewer {
  export interface Item {
    id: string;
    /** Only read out. */
    title: string;
    /** One below the other, such as the sheets of a video. */
    sources: readonly string[];
    /** Above them. */
    hint?: string | undefined;
  }
  export interface Props {
    items: readonly Item[];
    /** Null: closed. */
    shownId: string | null;
    onShow: (id: string) => void;
    onClose: () => void;
    /** It can't be loaded. */
    onMissing?: ((id: string) => void) | undefined;
  }
}
