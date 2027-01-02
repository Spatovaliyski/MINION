import { z } from 'zod';
import { idSchema } from './common.ts';
import { MAX_PICTURE_BYTES, MAX_PICTURE_SIDE, MAX_PICTURES, MAX_PICTURES_BYTES } from './limits.ts';

/** What both providers take. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const pictureTypeSchema = z.enum(PICTURE_TYPES);
export type PictureType = z.infer<typeof pictureTypeSchema>;

const SIGNATURES: readonly [PictureType, ...(number | null)[]][] = [
  ['image/png', 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  ['image/jpeg', 0xff, 0xd8, 0xff],
  ['image/gif', 0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
  ['image/gif', 0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  // RIFF, four bytes of length, WEBP.
  ['image/webp', 0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50],
];

/** By the first bytes: a name or a declared type says nothing about what a file holds. */
export const pictureTypeOf = (bytes: Uint8Array): PictureType | null =>
  SIGNATURES.find(([, ...signature]) => signature.every((byte, at) => byte === null || bytes[at] === byte))?.[0] ?? null;

export interface PictureSize {
  width: number;
  height: number;
}

/** Start-of-frame markers, which carry the size. The three left out mean something else. */
const isFrame = (marker: number): boolean => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

const jpegSize = (view: DataView): PictureSize | null => {
  for (let at = 2; at + 9 < view.byteLength && view.getUint8(at) === 0xff; ) {
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) at += 1;
    else if (isFrame(marker)) return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    else at += 2 + view.getUint16(at + 2);
  }
  return null;
};

/** WebP has three layouts, told apart by the fourth letter of the chunk: `VP8 `, `VP8L` and `VP8X`. */
const webpSize = (view: DataView): PictureSize | null => {
  if (view.byteLength < 30) return null;
  const layout = view.getUint8(15);
  const uint24 = (at: number) => view.getUint16(at, true) + view.getUint8(at + 2) * 0x10000;
  if (layout === 0x58) return { width: uint24(24) + 1, height: uint24(27) + 1 };
  if (layout === 0x20) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  if (layout !== 0x4c) return null;
  const both = view.getUint32(21, true);
  return { width: (both & 0x3fff) + 1, height: ((both >>> 14) & 0x3fff) + 1 };
};

/** In pixels, from the header. Null when the file doesn't say where it is looked for. */
export const pictureSizeOf = (type: PictureType, bytes: Uint8Array): PictureSize | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'image/png') return view.byteLength < 24 ? null : { width: view.getUint32(16), height: view.getUint32(20) };
  if (type === 'image/gif') return view.byteLength < 10 ? null : { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  return type === 'image/jpeg' ? jpegSize(view) : webpSize(view);
};

/** Why a file can't be passed to an agent. */
export type PictureRefusal = 'type' | 'bytes' | 'pixels';

/** The same check for the page, which can say it in the owner's words, and for the daemon, which decides. */
export const checkPicture = (bytes: Uint8Array): { type: PictureType } | { refused: PictureRefusal } => {
  const type = pictureTypeOf(bytes);
  if (!type) return { refused: 'type' };
  if (bytes.length > MAX_PICTURE_BYTES) return { refused: 'bytes' };
  const size = pictureSizeOf(type, bytes);
  return size && Math.max(size.width, size.height) > MAX_PICTURE_SIDE ? { refused: 'pixels' } : { type };
};

const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/**
 * The pictures that come with a message or a task, each as its file in base64. They travel in the
 * request itself, so that they are stored with what they belong to or not at all.
 */
export const newPicturesSchema = z
  .array(z.base64().min(1).max(base64Length(MAX_PICTURE_BYTES), 'A picture is too large'))
  .min(1)
  .max(MAX_PICTURES)
  .refine(all => all.reduce((sum, data) => sum + data.length, 0) <= base64Length(MAX_PICTURES_BYTES), 'The pictures are too large together');

/** A request with pictures is far larger than any other. */
export const MAX_PICTURE_BODY_BYTES = base64Length(MAX_PICTURES_BYTES) + 1024 * 1024;

export const pictureViewSchema = z.object({
  id: idSchema,
  type: pictureTypeSchema,
  bytes: z.number().int().positive(),
  /** It is a sheet with moments of this video. All sheets of one video stand side by side. */
  video: z.object({ id: idSchema, durationMs: z.number().int().positive(), moments: z.array(z.number().int().nonnegative()) }).optional(),
});
export type PictureView = z.infer<typeof pictureViewSchema>;

/** In place of the name of a tool: the agent wrote `![what](file)` into its message, and this is a copy of that file. */
export const SHOWN_PICTURE = 'shown_picture';

/** Where a paired device reads a picture. */
export const PICTURE_PATH = '/api/pictures/:id';
export const pictureUrl = (id: string): string => PICTURE_PATH.replace(':id', encodeURIComponent(id));
