import path from 'node:path';
import type { NativeImage } from 'electron';

const SIZE = 16;

/**
 * The menu bar of a Mac has one of its own, in one colour that macOS changes with the bar. Its larger version lies
 * beside it, and Electron finds that by its name. Elsewhere it is the icon of the app.
 */
export const trayIcon = (images: { createFromPath(file: string): NativeImage }, resources: string, isMac: boolean): NativeImage => {
  if (!isMac) return images.createFromPath(path.join(resources, 'icon.png')).resize({ width: SIZE, height: SIZE });
  const image = images.createFromPath(path.join(resources, 'iconTemplate.png'));
  image.setTemplateImage(true);
  return image;
};
