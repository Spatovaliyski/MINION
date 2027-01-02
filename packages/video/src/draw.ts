import { SIGN_SIDE, signOf } from '@orc/contracts';

export const drawingOn = (width: number, height: number, options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', options);
  if (!context) throw new Error('This browser cannot draw');
  context.imageSmoothingQuality = 'high';
  return context;
};

/** Draws each picture small, always on the same canvas. */
export const createSigner = (): ((source: CanvasImageSource) => Uint8Array) => {
  let small: CanvasRenderingContext2D | null = null;
  return source => {
    small ??= drawingOn(SIGN_SIDE, SIGN_SIDE, { willReadFrequently: true });
    small.drawImage(source, 0, 0, SIGN_SIDE, SIGN_SIDE);
    return signOf(small.getImageData(0, 0, SIGN_SIDE, SIGN_SIDE).data);
  };
};
