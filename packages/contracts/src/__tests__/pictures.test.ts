import { describe, expect, it } from 'vitest';
import { checkPicture, MAX_PICTURE_BYTES, MAX_PICTURE_SIDE, pictureSizeOf, pictureTypeOf } from '../index.ts';

const hex = (text: string): Uint8Array => Uint8Array.from(text.replaceAll(' ', '').match(/../g) ?? [], pair => Number.parseInt(pair, 16));
const ascii = (text: string): Uint8Array => Uint8Array.from(text, letter => letter.charCodeAt(0));
/** 640 by 480, as each format writes it down. */
const SAMPLES = {
  'image/png': hex('89504e470d0a1a0a 0000000d 49484452 00000280 000001e0'),
  'image/gif': hex('474946383961 8002 e001'),
  // An application segment comes before the frame.
  'image/jpeg': hex('ffd8 ffe0 0004 0000 ffc0 000b 08 01e0 0280 01'),
  'image/webp': hex('52494646 00000000 57454250 56503858 0a000000 00000000 7f0200 df0100'),
};

describe('reading a picture by its first bytes', () => {
  it.each(Object.entries(SAMPLES))('knows %s and its size', (type, bytes) => {
    expect(pictureTypeOf(bytes)).toBe(type);
    expect(pictureSizeOf(type as keyof typeof SAMPLES, bytes)).toEqual({ width: 640, height: 480 });
  });

  it('reads the two other kinds of WebP', () => {
    const lossy = hex('52494646 00000000 57454250 56503820 0a000000 000000 9d012a 8002 e001');
    const lossless = hex('52494646 00000000 57454250 5650384c 0a000000 2f 7fc27700 0000000000');
    expect(pictureSizeOf('image/webp', lossy)).toEqual({ width: 640, height: 480 });
    expect(pictureSizeOf('image/webp', lossless)).toEqual({ width: 640, height: 480 });
  });

  it('takes nothing else for a picture, and says when a file does not tell its size', () => {
    for (const text of ['', '<svg/>', 'RIFF....WAVE', '\u0089PNG']) expect(pictureTypeOf(ascii(text))).toBeNull();
    expect(pictureSizeOf('image/jpeg', hex('ffd8 ffd9'))).toBeNull();
  });

  it('refuses what an agent could not take, and says why', () => {
    const png = (width: number, length = 24) => {
      const file = new Uint8Array(length);
      file.set(SAMPLES['image/png']);
      new DataView(file.buffer).setUint32(16, width);
      return file;
    };
    expect(checkPicture(png(MAX_PICTURE_SIDE))).toEqual({ type: 'image/png' });
    expect(checkPicture(png(MAX_PICTURE_SIDE + 1))).toEqual({ refused: 'pixels' });
    expect(checkPicture(png(10, MAX_PICTURE_BYTES + 1))).toEqual({ refused: 'bytes' });
    expect(checkPicture(ascii('<svg/>'))).toEqual({ refused: 'type' });
  });
});
