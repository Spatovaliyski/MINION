import type { MessageView } from '@orc/contracts';
import { PictureButton } from 'components/PictureButton';
import { PictureThumbnails } from 'components/PictureThumbnails';
import { Button } from 'components/ui/Button';
import { useConnection } from 'hooks/useLive';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { useEditState, useMessageEdit } from 'hooks/useMessageEdit';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { shownPictures } from 'utils/pictures';
import cssClasses from './MessageEditor.scss';

/** Changes a message of the owner in the place of its bubble, for as long as no agent has read it. */
export function MessageEditor({ message, isLive, takesFocus, onTyping }: MessageEditor.Props) {
  const { t } = useTranslation();
  const { state, close } = useEditState(message);
  const { text, setText, pictures, addPictures, removePicture, target, isEmpty, isPreparing, busy, save, sendAsNew, moveToBox } = useMessageEdit(message);
  const isOnline = useConnection().connection === 'online';
  // A phone's Enter key is the only way to start a new line there.
  const isTouch = useMediaQuery('(pointer: coarse)');
  const input = React.useRef<HTMLTextAreaElement>(null);
  const isTaken = state === 'taken';
  const canSave = isOnline && !busy && !isEmpty && !isPreparing && !isTaken;

  const shouldFocus = React.useRef(takesFocus);
  React.useEffect(() => {
    if (!shouldFocus.current) return;
    const field = input.current!;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  // A field that is removed reports no blur.
  const latestOnTyping = React.useRef(onTyping);
  React.useEffect(() => () => latestOnTyping.current(false), []);

  // What to do now stands below the text, where a question that comes up can have pushed it out of sight.
  const form = React.useRef<HTMLFormElement>(null);
  React.useEffect(() => {
    if (isTaken && form.current!.contains(document.activeElement)) form.current!.scrollIntoView?.({ block: 'end' });
  }, [isTaken]);

  const submit = () => {
    if (canSave) void save();
  };

  return (
    <form
      {...target}
      ref={form}
      className={cssClasses.editor}
      aria-label={t('session.edit.label')}
      onFocus={() => onTyping(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) onTyping(false);
      }}
      onSubmit={event => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || busy) return;
        // A picture shown large closes itself, and what the agent didn't get isn't thrown away by a key.
        if (isTaken || (event.target as Element).closest('dialog')) return;
        event.preventDefault();
        close();
      }}
    >
      <PictureThumbnails
        className={cssClasses.pictures}
        pictures={shownPictures(pictures)}
        onRemove={busy ? undefined : removePicture}
      />
      <textarea
        ref={input}
        className={cssClasses.input}
        aria-label={t('session.edit.label')}
        value={text}
        readOnly={busy}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          // While an input method is composing, Enter picks a word.
          if (event.key !== 'Enter' || event.shiftKey || isTouch || isTaken || event.nativeEvent.isComposing) return;
          event.preventDefault();
          submit();
        }}
      />
      {/* Always there, so that a screen reader hears what appears in it. */}
      <p className={cssClasses.taken} role="status">
        {isTaken ? t('session.edit.taken') : isPreparing && t('common.pictures.wait')}
      </p>
      <div className={cssClasses.footer}>
        {isTaken ? (
          <>
            <Button size="sm" kind="ghost" disabled={busy} onClick={() => close()}>
              {t('session.edit.discard')}
            </Button>
            {isLive && moveToBox && (
              <Button size="sm" disabled={busy || !isOnline || isEmpty || isPreparing} onClick={() => void moveToBox()}>
                {t('session.edit.to_box')}
              </Button>
            )}
            {isLive && (
              <Button size="sm" kind="primary" loading={busy} disabled={!isOnline || isEmpty || isPreparing} onClick={() => void sendAsNew()}>
                {t('session.edit.send_new')}
              </Button>
            )}
          </>
        ) : (
          <>
            <span className={cssClasses.attach}>
              <PictureButton onPick={addPictures} />
            </span>
            <Button size="sm" kind="ghost" disabled={busy} onClick={() => close()}>
              {t('session.edit.cancel')}
            </Button>
            <Button size="sm" kind="primary" type="submit" loading={busy} disabled={!canSave}>
              {t('session.edit.save')}
            </Button>
          </>
        )}
      </div>
    </form>
  );
}

export namespace MessageEditor {
  export interface Props {
    message: MessageView;
    /** This conversation goes on, so something can be sent to it. */
    isLive: boolean;
    /** The owner has just opened it. */
    takesFocus: boolean;
    /** The focus came into it or left it. */
    onTyping: (isTyping: boolean) => void;
  }
}
