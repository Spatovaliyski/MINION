import classnames from 'classnames';
import { PictureViewer } from 'components/PictureViewer';
import { IconButton } from 'components/ui/IconButton';
import { Film, Play, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { clock } from 'utils/clock';
import type { ShownPicture } from 'utils/pictures';
import cssClasses from './PictureThumbnails.scss';

/**
 * Small views of pictures. A press shows one large here, because a link would leave the desktop app
 * for a browser that isn't paired. With `onRemove`, each can be taken off. A video shows the moments that the agent got of it.
 */
export function PictureThumbnails({ pictures: given, onRemove, hidesMissing = false, isLarge = false, className }: PictureThumbnails.Props) {
  const { t } = useTranslation();
  const [shownId, setShownId] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState<readonly string[]>([]);
  const pictures = given.filter(({ id }) => !missing.includes(id));
  const onMissing = hidesMissing ? (id: string) => setMissing(ids => [...ids, id]) : undefined;
  if (pictures.length === 0) return null;

  const nameOf = ({ name, video }: PictureThumbnails.Picture, usual: string) =>
    name ?? (video ? (video.durationMs === null ? t('common.pictures.video') : t('common.pictures.video_of', { time: clock(Math.round(video.durationMs / 1000)) })) : usual);

  return (
    <>
      <ul className={classnames(cssClasses.list, className)}>
        {pictures.map((picture, index) => (
          <li key={picture.id} className={cssClasses.item}>
            <button
              type="button"
              className={classnames(cssClasses.thumbnail, isLarge && cssClasses.large)}
              // A video that was only just attached.
              disabled={picture.src === ''}
              onClick={() => setShownId(picture.id)}
            >
              {picture.src === '' ? (
                <Film size={20} strokeWidth={1.5} role="img" aria-label={nameOf(picture, '')} />
              ) : (
                <img src={picture.src} alt={nameOf(picture, t('common.pictures.nth', { number: index + 1 }))} onError={onMissing && (() => onMissing(picture.id))} />
              )}
              {picture.video && picture.video.durationMs !== null && (
                <span className={cssClasses.length} aria-hidden>
                  <Play size={10} fill="currentColor" strokeWidth={0} />
                  {clock(Math.round(picture.video.durationMs / 1000))}
                </span>
              )}
            </button>
            {picture.video && picture.video.progress !== null && <progress className={cssClasses.progress} aria-label={t('common.pictures.preparing')} max={1} value={picture.video.progress} />}
            {onRemove && (
              <IconButton
                kind="secondary"
                className={cssClasses.remove}
                label={picture.video ? t('common.pictures.remove_video') : t('common.pictures.remove', { number: index + 1 })}
                icon={<X size={14} strokeWidth={2} aria-hidden />}
                onClick={() => onRemove(picture.id)}
              />
            )}
          </li>
        ))}
      </ul>
      <PictureViewer
        // A video without a sheet yet has nothing to show.
        items={pictures
          .filter(({ src }) => src !== '')
          .map(picture => ({
            id: picture.id,
            title: nameOf(picture, t('common.pictures.title')),
            sources: picture.video?.sheets ?? [picture.src],
            hint: picture.video ? t('common.pictures.video_hint') : undefined,
          }))}
        shownId={shownId}
        onShow={setShownId}
        onClose={() => setShownId(null)}
        onMissing={onMissing}
      />
    </>
  );
}

export namespace PictureThumbnails {
  export interface Picture {
    id: string;
    src: string;
    /** What it is called. Left out: its number. */
    name?: string;
    /** It is a video, and `src` its first sheet. Empty until there is one. */
    video?: ShownPicture['video'];
  }
  export interface Props {
    pictures: readonly Picture[];
    onRemove?: (id: string) => void;
    /** Takes out one that can't be loaded, where something else already says that there was one. */
    hidesMissing?: boolean;
    /** To be looked at where it stands, and whole. */
    isLarge?: boolean;
    className?: string;
  }
}
