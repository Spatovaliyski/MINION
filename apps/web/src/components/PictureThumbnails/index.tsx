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
export function PictureThumbnails({ pictures: given, onRemove, hidesMissing = false, className }: PictureThumbnails.Props) {
  const { t } = useTranslation();
  const [shownId, setShownId] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState<readonly string[]>([]);
  const pictures = given.filter(({ id }) => !missing.includes(id));
  const shown = pictures.find(picture => picture.id === shownId);
  const onMissing = (id: string) => (hidesMissing ? () => setMissing(ids => [...ids, id]) : undefined);
  if (pictures.length === 0) return null;

  return (
    <>
      <ul className={classnames(cssClasses.list, className)}>
        {pictures.map((picture, index) => (
          <li key={picture.id} className={cssClasses.item}>
            <button type="button" className={cssClasses.thumbnail} onClick={() => setShownId(picture.id)}>
              <img src={picture.src} alt={picture.name ?? t('common.pictures.nth', { number: index + 1 })} onError={onMissing(picture.id)} />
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
      <Dialog open={shown !== undefined} title={shown?.name ?? t('common.pictures.title')} className={cssClasses.viewer} onClose={() => setShownId(null)}>
        {shown && <img className={cssClasses.full} src={shown.src} alt={shown.name ?? t('common.pictures.title')} onError={onMissing(shown.id)} />}
      </Dialog>
    </>
  );
}

export namespace PictureThumbnails {
  export interface Picture {
    id: string;
    src: string;
    /** What it is called. Left out: its number. */
    name?: string;
  }
  export interface Props {
    pictures: readonly Picture[];
    onRemove?: (id: string) => void;
    /** Takes out one that can't be loaded, where something else already says that there was one. */
    hidesMissing?: boolean;
    className?: string;
  }
}
