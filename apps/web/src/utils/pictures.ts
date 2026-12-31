import { checkPicture, MAX_PICTURE_BYTES, MAX_PICTURES, MAX_PICTURES_BYTES, pictureUrl, MAX_PICTURE_SIDE, SHRUNK_PICTURE_SIDE, type PictureRefusal, type PictureView } from '@orc/contracts';
import config from 'config';
import { randomKey } from 'utils/randomKey';

const SHRUNK_QUALITY = 0.9;

const MB = 1024 * 1024;
/** What the texts about a refused picture name. */
export const PICTURE_LIMITS = { count: MAX_PICTURES, bytes: MAX_PICTURE_BYTES / MB, total: MAX_PICTURES_BYTES / MB, pixels: MAX_PICTURE_SIDE };

/** A picture that is attached and not sent yet. `url` holds the file itself, so it can be shown and sent. */
export interface ChosenPicture {
  id: string;
  url: string;
  bytes: number;
  /** One of a message that is being edited: the daemon has it, and `url` is its address. */
  isStored?: true;
}

/** Why a picture was not attached. */
export type PictureProblem = PictureRefusal | 'count' | 'total';

const dataUrlOf = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Where the pictures of a message or task are read, for `PictureThumbnails`. */
export const storedPictures = (pictures: readonly PictureView[] = []): { id: string; src: string }[] =>
  pictures.map(({ id }) => ({ id, src: `${config.apiUrl}${pictureUrl(id)}` }));

/** Those of a message, to go on with in an edit. */
export const attachedPictures = (pictures: readonly PictureView[] = []): ChosenPicture[] => {
  const bytes = new Map(pictures.map(picture => [picture.id, picture.bytes]));
  return storedPictures(pictures).map(({ id, src }) => ({ id, url: src, bytes: bytes.get(id) ?? 0, isStored: true }));
};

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
  // Not worth reading.
  if (file.size > MAX_PICTURE_BYTES) return 'bytes';
  let data: string;
  try {
    data = uploadOf({ url: await dataUrlOf(file) });
  } catch {
    return 'type';
  }
  const found = checkPicture(bytesOf(data));
  // The type by the content, whatever the file is called.
  return 'refused' in found ? found.refused : { id: randomKey(), url: `data:${found.type};base64,${data}`, bytes: file.size };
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

/** Takes as many as one message or task may have. `problem`: why the first one that was left out was. */
export const addPictures = (
  current: readonly ChosenPicture[],
  added: readonly (ChosenPicture | PictureRefusal)[],
): { pictures: ChosenPicture[]; problem: PictureProblem | null } => {
  const pictures = [...current];
  let bytes = pictures.reduce((sum, picture) => sum + picture.bytes, 0);
  let problem: PictureProblem | null = null;
  for (const picture of added) {
    if (typeof picture === 'string') problem ??= picture;
    else if (pictures.length >= MAX_PICTURES) problem ??= 'count';
    else if (bytes + picture.bytes > MAX_PICTURES_BYTES) problem ??= 'total';
    else {
      pictures.push(picture);
      bytes += picture.bytes;
    }
  }
  return { pictures, problem };
};
