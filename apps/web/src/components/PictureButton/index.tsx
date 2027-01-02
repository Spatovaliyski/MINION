import { PICTURE_TYPES } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { ImagePlus, Paperclip } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './PictureButton.scss';

/** Picks picture files. `labelled` shows words beside the icon, for places with room. `plain` shows them without a frame, as far as they fit. */
export function PictureButton({ onPick, labelled = false, plain = false }: PictureButton.Props) {
  const { t } = useTranslation();
  const input = React.useRef<HTMLInputElement>(null);
  const open = () => input.current?.click();

  return (
    <>
      {labelled ? (
        <Button size="sm" icon={<ImagePlus size={16} strokeWidth={1.75} aria-hidden />} onClick={open}>
          {t('common.pictures.add')}
        </Button>
      ) : plain ? (
        <IconButton
          label={t('common.pictures.add')}
          className={cssClasses.plain}
          icon={
            <>
              <Paperclip size={14} strokeWidth={1.75} aria-hidden />
              <span className={cssClasses.name}>{t('common.pictures.short')}</span>
            </>
          }
          onClick={open}
        />
      ) : (
        // Alone it is what attaches to a message, as in other chats.
        <IconButton label={t('common.pictures.add')} icon={<Paperclip size={16} strokeWidth={1.75} aria-hidden />} onClick={open} />
      )}
      {/* Naming the types also makes a phone turn its own format into one of them. */}
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={[...PICTURE_TYPES, 'video/*'].join(',')}
        onChange={event => {
          onPick([...(event.target.files ?? [])]);
          // So that picking the same file again, after removing it, counts as a change.
          event.target.value = '';
        }}
      />
    </>
  );
}

export namespace PictureButton {
  export interface Props {
    onPick: (files: File[]) => void | Promise<void>;
    labelled?: boolean;
    plain?: boolean;
  }
}
