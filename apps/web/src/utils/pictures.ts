import {
  checkPicture,
  MAX_PICTURE_BYTES,
  MAX_PICTURE_SIDE,
  MAX_PICTURES,
  MAX_PICTURES_BYTES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_MS,
  pictureTypeOf,
  pictureUrl,
  SHRUNK_PICTURE_SIDE,
  VIDEO_SIGNATURE_BYTES,
  videoTypeOf,
  type Id,
  type NewVideo,
  type PictureRefusal,
  type PictureView,
} from '@orc/contracts';
import config from 'config';
import { randomKey } from 'utils/randomKey';

const SHRUNK_QUALITY = 0.9;
/** Enough to tell the type of a picture. */
const SIGNATURE_BYTES = 32;

const MB = 1024 * 1024;
/** What the texts about a refused picture name. */
export const PICTURE_LIMITS = { count: MAX_PICTURES, bytes: MAX_PICTURE_BYTES / MB, total: MAX_PICTURES_BYTES / MB, pixels: MAX_PICTURE_SIDE, video: MAX_VIDEO_BYTES / MB, minutes: MAX_VIDEO_MS / 60_000 };

/** A video that is attached. Its file goes to the daemon at once, and the message says which one it was. */
export interface ChosenVideo {
  /** The daemon's name for the file. Null until it has it. */
  id: Id | null;
  /** Null until it was looked through. */
  durationMs: number | null;
  facts: Pick<NewVideo, 'width' | 'height' | 'everyMs'> | null;
  /** The overview that the agent gets. `pictureId`: of a stored one. */
  sheets: readonly { url: string; moments: number[]; pictureId?: Id }[];
  /** How far it is prepared, from 0 to 1. Null: it can be sent. */
  progress: number | null;
  /** Ends what still goes on for it, and has the daemon forget its file. */
  discard?: () => void;
}

/** A picture that is attached and not sent yet. `url` holds the file itself, so it can be shown and sent. */
export interface ChosenPicture {
  id: string;
  /** Of a video its first sheet, and empty until there is one. */
  url: string;
  bytes: number;
  video?: ChosenVideo;
  /** One of a message that is being edited: the daemon has it, and `url` is its address. */
  isStored?: true;
}

/** One for `PictureThumbnails`. */
export interface ShownPicture {
  id: string;
  src: string;
  /** It is a video, and `src` its first sheet. */
  video?: { durationMs: number | null; sheets: readonly string[]; progress: number | null };
}

/** Why a picture was not attached. */
export type PictureProblem = PictureRefusal | 'count' | 'total' | 'video' | 'video_bytes' | 'video_long' | 'video_count';

export const isVideo = ({ type }: Blob): boolean => type.startsWith('video/');
/** What can be attached. */
export const isAttachable = (file: Blob): boolean => file.type.startsWith('image/') || isVideo(file);

export const dataUrlOf = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Those of a message, to go on with in an edit. The sheets of a video are one. */
export const attachedPictures = (pictures: readonly PictureView[] = []): ChosenPicture[] => {
  const found = new Map<Id, ChosenPicture>();
  for (const { id, bytes, video } of pictures) {
    const url = `${config.apiUrl}${pictureUrl(id)}`;
    const key = video?.id ?? id;
    const before = found.get(key);
    const sheets = [...(before?.video?.sheets ?? []), { url, moments: video?.moments ?? [], pictureId: id }];
    found.set(key, {
      id: key,
      url: before?.url ?? url,
      bytes: (before?.bytes ?? 0) + bytes,
      isStored: true,
      ...(video && { video: { id: video.id, durationMs: video.durationMs, facts: null, sheets, progress: null } }),
    });
  }
  return [...found.values()];
};

/** For `PictureThumbnails`. */
export const shownPictures = (pictures: readonly ChosenPicture[]): ShownPicture[] =>
  pictures.map(({ id, url, video }) => ({ id, src: url, ...(video && { video: { durationMs: video.durationMs, sheets: video.sheets.map(sheet => sheet.url), progress: video.progress } }) }));

/** Those of a message or task, for `PictureThumbnails`. */
export const storedPictures = (pictures: readonly PictureView[] = []): ShownPicture[] => shownPictures(attachedPictures(pictures));

/** Whether something of them isn't ready to be sent. */
export const isPreparing = (pictures: readonly ChosenPicture[]): boolean => pictures.some(({ video }) => video !== undefined && video.progress !== null);

/** What goes with a new message or task. */
export interface Attached {
  /** Each file in base64. */
  pictures?: string[];
  video?: NewVideo;
}

/** The new ones among them, as the daemon takes them. */
export const attachedOf = (chosen: readonly ChosenPicture[]): Attached => {
  const added = chosen.filter(({ isStored }) => !isStored);
  const pictures = added.filter(({ video }) => !video).map(uploadOf);
  const video = added.find(one => one.video)?.video;
  return {
    ...(pictures.length > 0 && { pictures }),
    ...(video && video.id !== null && video.durationMs !== null && video.facts && { video: { id: video.id, durationMs: video.durationMs, ...video.facts, sheets: video.sheets.map(({ url, moments }) => ({ picture: uploadOf({ url }), moments })) } }),
  };
};

/** The stored ones among them, by the daemon's ids. */
export const keptOf = (chosen: readonly ChosenPicture[]): Id[] =>
  chosen.filter(({ isStored }) => isStored).flatMap(({ id, video }) => video?.sheets.flatMap(({ pictureId }) => pictureId ?? []) ?? [id]);

/** The file in base64, as the daemon takes it. */
export const uploadOf = ({ url }: Pick<ChosenPicture, 'url'>): string => url.slice(url.indexOf(',') + 1);

const bytesOf = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return bytes;
};

/** A picture handed over in base64, as a file to attach. */
export const fileOf = (base64: string, type: string): Blob => new Blob([bytesOf(base64)], { type });

/** A smaller JPEG of a picture. Null when this browser can't draw it anew. */
const shrunk = async (file: Blob): Promise<Blob | null> => {
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, SHRUNK_PICTURE_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d');
    if (!context) return null;
    // JPEG has no transparency, which would turn black.
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', SHRUNK_QUALITY));
  } catch {
    return null;
  }
};

const asItIs = async (file: Blob): Promise<ChosenPicture | PictureRefusal> => {
  let data: string;
  try {
    // Before its size: a video is no picture that is too large. The rest of a large file is not worth reading.
    if (!pictureTypeOf(bytesOf(uploadOf({ url: await dataUrlOf(file.slice(0, SIGNATURE_BYTES)) })))) return 'type';
    if (file.size > MAX_PICTURE_BYTES) return 'bytes';
    data = uploadOf({ url: await dataUrlOf(file) });
  } catch {
    return 'type';
  }
  const found = checkPicture(bytesOf(data));
  // The type by the content, whatever the file is called.
  return 'refused' in found ? found.refused : { id: randomKey(), url: `data:${found.type};base64,${data}`, bytes: file.size };
};

/** What the daemon will check of the file of a video, before all of it is sent. */
export const videoProblem = async (file: Blob): Promise<PictureProblem | null> => {
  if (file.size > MAX_VIDEO_BYTES) return 'video_bytes';
  try {
    return videoTypeOf(bytesOf(uploadOf({ url: await dataUrlOf(file.slice(0, VIDEO_SIGNATURE_BYTES)) }))) ? null : 'video';
  } catch {
    return 'video';
  }
};

/**
 * Checks what the daemon will check, so that the owner hears why in plain words. A picture that is
 * only too large, such as a phone's photo, is made smaller first.
 */
export const readPicture = async (file: Blob): Promise<ChosenPicture | PictureRefusal> => {
  const found = await asItIs(file);
  if (found !== 'bytes' && found !== 'pixels') return found;
  const smaller = await shrunk(file);
  return smaller ? asItIs(smaller) : found;
};

/** Takes as many as one message or task may have. `problems`: for each of the added ones why it was left out, or null. */
export const addPictures = (
  current: readonly ChosenPicture[],
  added: readonly (ChosenPicture | PictureRefusal)[],
): { pictures: ChosenPicture[]; problems: (PictureProblem | null)[] } => {
  const pictures = [...current];
  let bytes = pictures.reduce((sum, picture) => sum + picture.bytes, 0);
  const problems = added.map(picture => {
    if (typeof picture === 'string') return picture;
    if (pictures.filter(({ video }) => !video).length >= MAX_PICTURES) return 'count';
    if (bytes + picture.bytes > MAX_PICTURES_BYTES) return 'total';
    pictures.push(picture);
    bytes += picture.bytes;
    return null;
  });
  return { pictures, problems };
};
