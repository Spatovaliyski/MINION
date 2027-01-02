import { OrcError, type MessageView } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useDraft, useDraftStore, type EditState } from 'hooks/useDraft';
import { usePictures } from 'hooks/usePictures';
import { useSendMessage } from 'hooks/useSendMessage';
import * as React from 'react';
import { SessionsService } from 'services/Sessions';
import { attachedOf, attachedPictures, dataUrlOf, isPreparing, keptOf, readPicture, type ChosenPicture } from 'utils/pictures';
import { randomKey } from 'utils/randomKey';

const editKey = ({ id }: MessageView) => `edit/${id}`;

/** One that another page took off can't be kept any more. */
const stillThere = (pictures: readonly ChosenPicture[], message: MessageView) =>
  pictures.filter(({ id, isStored }) => !isStored || message.pictures?.some(picture => picture.id === id || picture.video?.id === id));

const isSame = (message: MessageView, text: string, pictures: readonly ChosenPicture[]) =>
  text === message.body && pictures.length === attachedPictures(message.pictures).length && pictures.every(({ isStored }) => isStored);

/**
 * Whether the owner is changing this message, null when not. `taken`: the agent has read it, so what
 * was typed can only go another way. Kept like a draft, so scrolling or a new session loses nothing.
 */
export function useEditState(message: MessageView) {
  const drafts = useDraftStore();
  const key = editKey(message);
  const edit = React.useSyncExternalStore(drafts.subscribe, () => drafts.edit(key));
  const { text } = useDraft(key);
  const pictures = React.useSyncExternalStore(drafts.subscribe, () => drafts.pictures(key));
  const isTaken = edit === 'refused' || !message.isEditable;
  // With nothing changed there is nothing to rescue. It also ends an edit whose answer got lost on the way.
  const isOver = isTaken && isSame(message, text, stillThere(pictures, message));
  const state: 'open' | 'taken' | null = edit === null || isOver ? null : isTaken ? 'taken' : 'open';

  const set = (next: EditState | null, body: string, attached: readonly ChosenPicture[]) => {
    drafts.setText(key, body);
    drafts.setPictures(key, attached);
    drafts.setEdit(key, next);
  };

  return {
    state,
    start: () => set('open', message.body, attachedPictures(message.pictures)),
    /** `isSent`: what was attached is part of a message now. */
    close: (isSent = false) => {
      drafts.setPictures(key, [], isSent);
      set(null, '', []);
    },
  };
}

/** The change of a message that waits, while `useEditState` says that there is one. */
export const useMessageEdit: (message: MessageView) => {
  text: string;
  setText: (text: string) => void;
  pictures: readonly ChosenPicture[];
  addPictures: (files: readonly Blob[]) => Promise<void>;
  removePicture: (id: string) => void;
  /** For the form, as in `usePictures`. */
  target: ReturnType<typeof usePictures>['target'];
  /** Neither text nor pictures are left. */
  isEmpty: boolean;
  /** A video isn't ready to be sent yet. */
  isPreparing: boolean;
  busy: boolean;
  /** Ends the edit, unless it failed or the agent was faster. */
  save: () => Promise<void>;
  /** Once the agent has read the message. */
  sendAsNew: () => Promise<void>;
  /** Null while something unsent is in the message box. */
  moveToBox: (() => Promise<void>) | null;
} = message => {
  const { projectId, recipient } = message;
  const key = editKey(message);
  // Only messages to agents can be edited.
  const to = recipient === 'owner' ? 'lead' : recipient;
  const box = `${projectId}/${to}`;
  const drafts = useDraftStore();
  const { close } = useEditState(message);
  const { text, setDraft } = useDraft(key);
  const { pictures: attached, add, remove, target } = usePictures(key, projectId);
  const isBoxEmpty = () => drafts.text(box) === '' && drafts.pictures(box).length === 0;
  const canMove = React.useSyncExternalStore(drafts.subscribe, isBoxEmpty);
  const { busy, run } = useAction();
  const { sending, send } = useSendMessage(projectId, to);
  const [service] = React.useState(() => new SessionsService());
  const pictures = stillThere(attached, message);

  /** As files of their own. The stored ones belong to the message that was read. */
  const loadPictures = () =>
    run(() =>
      Promise.all(
        pictures.map(async picture => {
          if (!picture.isStored) return picture;
          if (picture.video) {
            const sheets = await Promise.all(picture.video.sheets.map(async ({ moments, pictureId }) => ({ url: await dataUrlOf(await service.picture(pictureId!)), moments })));
            // The daemon has the file and knows more about it already, so what is said here is not looked at.
            return { id: randomKey(), url: sheets[0]!.url, bytes: picture.bytes, video: { ...picture.video, facts: { width: 1, height: 1, everyMs: 0 }, sheets } };
          }
          const file = await readPicture(await service.picture(picture.id));
          if (typeof file === 'string') throw new OrcError('not_found', 'The picture can not be read');
          return file;
        }),
      ),
    );

  const save = async () => {
    if (isSame(message, text, pictures)) return close();
    const change = { body: text, keepPictures: keptOf(pictures), ...attachedOf(pictures) };
    const saved = await run(
      () =>
        service.edit(projectId, message.id, change).then(
          () => true,
          (error: unknown) => {
            if (error instanceof OrcError && error.code === 'expired') return false;
            throw error;
          },
        ),
      { conflict: 'session.edit.conflict' },
    );
    if (saved?.value) close(true);
    // The event that says so may still be on its way.
    else if (saved) drafts.setEdit(key, 'refused');
  };

  const sendAsNew = async () => {
    const files = await loadPictures();
    if (files && (await send(text, 'queue', attachedOf(files.value)))) close(true);
  };

  const moveToBox = async () => {
    const files = await loadPictures();
    // Something may have been typed there meanwhile.
    if (!files || !isBoxEmpty()) return;
    drafts.setText(box, text);
    drafts.setPictures(box, files.value);
    close();
  };

  return {
    text,
    setText: setDraft,
    pictures,
    addPictures: add,
    removePicture: id => remove({ id }),
    target,
    isEmpty: text.trim() === '' && pictures.length === 0,
    isPreparing: isPreparing(pictures),
    busy: busy || sending,
    save,
    sendAsNew,
    moveToBox: canMove ? moveToBox : null,
  };
};
