import classnames from 'classnames';
import { Dialog } from 'components/ui/Dialog';
import { IconButton } from 'components/ui/IconButton';
import { X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './PictureThumbnails.scss';

/**
 * Small views of pictures. A press shows one large here, because a link would leave the desktop app
 * for a browser that isn't paired. With `onRemove`, each can be taken off.
 */
export function PictureThumbnails({ pictures, onRemove, className }: PictureThumbnails.Props) {
  const { t } = useTranslation();
  const [shownId, setShownId] = React.useState<string | null>(null);
  const shown = pictures.find(picture => picture.id === shownId);
  if (pictures.length === 0) return null;

  return (
    <>
      <ul className={classnames(cssClasses.list, className)}>
        {pictures.map((picture, index) => (
          <li key={picture.id} className={cssClasses.item}>
            <button type="button" className={cssClasses.thumbnail} onClick={() => setShownId(picture.id)}>
              <img src={picture.src} alt={t('common.pictures.nth', { number: index + 1 })} />
            </button>
            {onRemove && (
              <IconButton
                kind="secondary"
                className={cssClasses.remove}
                label={t('common.pictures.remove', { number: index + 1 })}
                icon={<X size={14} strokeWidth={2} aria-hidden />}
                onClick={() => onRemove(picture.id)}
              />
            )}
          </li>
        ))}
      </ul>
      <Dialog open={shown !== undefined} title={t('common.pictures.title')} className={cssClasses.viewer} onClose={() => setShownId(null)}>
        {shown && <img className={cssClasses.full} src={shown.src} alt={t('common.pictures.title')} />}
      </Dialog>
    </>
  );
}

export namespace PictureThumbnails {
  export interface Picture {
    id: string;
    src: string;
  }
  export interface Props {
    pictures: readonly Picture[];
    onRemove?: (id: string) => void;
    className?: string;
  }
}
