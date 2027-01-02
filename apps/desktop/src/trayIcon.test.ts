import type { NativeImage } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { trayIcon } from './trayIcon.ts';

const images = () => {
  const image = { resize: vi.fn(() => 'small'), setTemplateImage: vi.fn() };
  return { image, createFromPath: vi.fn(() => image as unknown as NativeImage) };
};

it('gives the menu bar of a Mac its own image, for macOS to colour', () => {
  const { image, createFromPath } = images();

  expect(trayIcon({ createFromPath }, 'res', true)).toBe(image);
  expect(createFromPath).toHaveBeenCalledWith(path.join('res', 'iconTemplate.png'));
  expect(image.setTemplateImage).toHaveBeenCalledWith(true);
  // That would throw away the larger one.
  expect(image.resize).not.toHaveBeenCalled();
});

it('leaves Windows the icon of the app', () => {
  const { image, createFromPath } = images();

  expect(trayIcon({ createFromPath }, 'res', false)).toBe('small');
  expect(createFromPath).toHaveBeenCalledWith(path.join('res', 'icon.png'));
  expect(image.resize).toHaveBeenCalledWith({ width: 16, height: 16 });
  expect(image.setTemplateImage).not.toHaveBeenCalled();
});

it.each([
  ['iconTemplate.png', 18],
  ['iconTemplate@2x.png', 36],
])('packs %s for a Mac, %i pixels wide', (file, size) => {
  const read = (from: string) => readFileSync(new URL(from, import.meta.url));
  const png = read(`../icons/${file}`);

  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
  const mac = /^mac:\r?\n(?:[ ].*\r?\n)+/m.exec(read('../electron-builder.yml').toString())?.[0];
  expect(mac).toContain(`{ from: stage/${file}, to: ${file} }`);
  expect(read('../scripts/build.mjs').toString()).toContain(`'${file}'`);
});
