import { useDraftPictures } from 'hooks/useDraft';
import { useToast } from 'hooks/useToast';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { addPictures, PICTURE_LIMITS, readPicture, type ChosenPicture } from 'utils/pictures';

/**
 * The pictures attached to an unsent message or task, kept like its text. `add` tells in a toast why
 * it left one out. Spread `target` on the form, so that pictures can be pasted and dropped there.
 */
export function usePictures(key: string) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { pictures, latest, setPictures } = useDraftPictures(key);

  const add = async (files: readonly Blob[]) => {
    const read = await Promise.all(files.map(readPicture));
    const { pictures: next, problem } = addPictures(latest(), read);
    setPictures(next);
    if (problem) addToast({ kind: 'error', message: t(`common.pictures.problem.${problem}`, PICTURE_LIMITS) });
  };

  const target = {
    onPaste: (event: React.ClipboardEvent) => {
      const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
      // Text that brings a picture with it, as from a document, is meant as text. macOS puts the
      // names of copied files beside them as text, which is not.
      const text = event.clipboardData.getData('text/plain').trim();
      const isText = text !== '' && !text.split(/[\r\n]+/).every(line => files.some(file => file.name === line));
      if (files.length === 0 || isText) return;
      event.preventDefault();
      void add(files);
    },
    onDragOver: (event: React.DragEvent) => {
      // Without this the browser opens the file in place of the app.
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    },
    onDrop: (event: React.DragEvent) => {
      const files = [...event.dataTransfer.files];
      if (files.length === 0) return;
      event.preventDefault();
      void add(files);
    },
  };

  return {
    pictures,
    add,
    target,
    /** Also for those that were sent, which leaves the ones that were added meanwhile. */
    remove: (...gone: readonly Pick<ChosenPicture, 'id'>[]) => setPictures(latest().filter(picture => !gone.some(({ id }) => id === picture.id))),
  };
}
