import { MAX_PICTURES_BYTES, type Id } from '@orc/contracts';
import { useDraftPictures } from 'hooks/useDraft';
import { useErrorToast } from 'hooks/useErrorToast';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { VideosService } from 'services/Videos';
import { addPictures, dataUrlOf, isAttachable, isVideo, PICTURE_LIMITS, readPicture, videoProblem, type ChosenPicture, type ChosenVideo, type PictureProblem } from 'utils/pictures';
import { randomKey } from 'utils/randomKey';
import { videoOverview } from 'utils/videoOverview';

/** Ends the preparing of a video for a reason that the owner can be told in plain words. */
class Refused extends Error {
  readonly problem: PictureProblem;

  constructor(problem: PictureProblem) {
    super(problem);
    this.problem = problem;
  }
}

/**
 * The pictures and the video attached to an unsent message or task, kept like its text. `add` tells in a toast why
 * it left each one out. A video is there at once, and is prepared and sent to the daemon meanwhile. Spread `target` on the form, so that pictures can be pasted and dropped there.
 */
export function usePictures(key: string, projectId: Id) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { toastError } = useErrorToast();
  const { pictures, latest, setPictures, updatePicture } = useDraftPictures(key);
  const [service] = React.useState(() => new VideosService());

  /** Resolves with why it could not be attached. Null also when it was taken off meanwhile. */
  const addVideo = async (file: Blob): Promise<PictureProblem | null> => {
    const problem = await videoProblem(file);
    if (problem) return problem;
    if (latest().some(({ video }) => video)) return 'video_count';

    const id = randomKey();
    const stop = new AbortController();
    let uploadedId: Id | null = null;
    const discard = () => {
      stop.abort();
      // Whatever can't be told now is forgotten by the daemon itself after a day.
      if (uploadedId !== null) void service.discard(projectId, uploadedId).catch(() => {});
    };
    const change = (next: Partial<ChosenVideo>, more: Partial<ChosenPicture> = {}) => updatePicture(id, picture => ({ ...picture, ...more, video: { ...picture.video!, ...next } }));
    const parts = { overview: 0, upload: 0 };
    let shown = 0;
    const progressOf = (part: keyof typeof parts) => (value: number) => {
      parts[part] = value;
      const percent = Math.round((parts.overview + parts.upload) * 50);
      if (percent === shown) return;
      shown = percent;
      change({ progress: percent / 100 });
    };
    setPictures([...latest(), { id, url: '', bytes: 0, video: { id: null, durationMs: null, facts: null, sheets: [], progress: 0, discard } }]);

    const look = async () => {
      const found = await videoOverview(file, { signal: stop.signal, onProgress: progressOf('overview') });
      if (typeof found === 'string') throw new Refused(found);
      const sheets = await Promise.all(found.sheets.map(async sheet => ({ url: await dataUrlOf(sheet.file), moments: sheet.moments })));
      const bytes = found.sheets.reduce((sum, sheet) => sum + sheet.file.size, 0);
      if (latest().reduce((sum, picture) => sum + picture.bytes, bytes) > MAX_PICTURES_BYTES) throw new Refused('total');
      const { durationMs, width, height, everyMs } = found;
      // It can be seen while the rest of the file is still on its way.
      change({ durationMs, facts: { width, height, everyMs }, sheets }, { url: sheets[0]!.url, bytes });
    };
    const upload = async () => {
      ({ id: uploadedId } = await service.upload(projectId, file, { signal: stop.signal, onProgress: progressOf('upload') }));
    };
    try {
      await Promise.all([look(), upload()]);
      change({ id: uploadedId, progress: null });
      return null;
    } catch (error) {
      if (stop.signal.aborted) return null;
      updatePicture(id, () => null);
      if (error instanceof Refused) return error.problem;
      toastError(error);
      return null;
    }
  };

  const add = async (files: readonly Blob[]) => {
    const images = files.filter(file => !isVideo(file));
    const videos = files.filter(isVideo);
    const read = await Promise.all(images.map(readPicture));
    const { pictures: next, problems } = addPictures(latest(), read);
    setPictures(next);
    tell(problems, images);
    // One after the other, so that the second one hears that there is one.
    for (const file of videos) tell([await addVideo(file)], [file]);
  };

  const tell = (problems: readonly (PictureProblem | null)[], files: readonly Blob[]) => {
    const left = new Map<PictureProblem, string[]>();
    problems.forEach((problem, at) => {
      if (!problem) return;
      const file = files[at];
      left.set(problem, [...(left.get(problem) ?? []), ...(file instanceof File && file.name !== '' ? [file.name] : [])]);
    });
    for (const [problem, names] of left) {
      const why = t(`common.pictures.problem.${problem}`, PICTURE_LIMITS);
      addToast({ kind: 'error', message: names.length === 0 ? why : t('common.pictures.left_out', { names: names.join(', '), why }) });
    }
  };

  const target = {
    onPaste: (event: React.ClipboardEvent) => {
      const files = [...event.clipboardData.files].filter(isAttachable);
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
    remove: ({ id }: Pick<ChosenPicture, 'id'>) => setPictures(latest().filter(picture => picture.id !== id)),
    /** Takes out those that were sent, and leaves the ones that were added meanwhile. */
    sent: (gone: readonly Pick<ChosenPicture, 'id'>[]) =>
      setPictures(
        latest().filter(picture => !gone.some(({ id }) => id === picture.id)),
        true,
      ),
  };
}
