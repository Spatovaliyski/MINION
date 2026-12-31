import type { Camera, Size } from './camera.ts';
import { toCss, type Rgb } from './color.ts';
import { readLines } from './lines.ts';
import type { Palette } from './palette.ts';
import { DOT_FLOATS, type Scene } from './scene.ts';

export interface StillRenderer {
  setScene(scene: Scene, palette: Palette): void;
  resize(size: Size, pixelRatio: number): void;
  /** Shows the camera at once by moving the finished drawing. It can be soft or cut off at the edges until `redraw`. */
  show(camera: Camera): void;
  /** Draws everything for this camera. Takes up to about a second for the largest graphs. */
  redraw(camera: Camera, light: Uint8Array, chosen: number): void;
}

interface Batch {
  color: string;
  width: number;
  segments: number[];
}

const step = (value: number, size: number): number => Math.max(1, Math.round(value / size)) * size;

/**
 * The map without a graphics card: one drawing of the same scene, moved as a picture while the user pans or zooms.
 * Lines of nearly the same colour and width are drawn in one stroke, because one stroke per segment takes
 * several times longer.
 */
export const createStillRenderer = (canvas: HTMLCanvasElement): StillRenderer | null => {
  const context = canvas.getContext('2d', { alpha: false });
  const drawing = document.createElement('canvas');
  const pen = drawing.getContext('2d', { alpha: false });
  if (!context || !pen) return null;
  let size: Size = { width: 0, height: 0 };
  let ratio = 1;
  let scene: Scene | null = null;
  let palette: Palette | null = null;
  let drawn: Camera | null = null;

  const glow = (x: number, y: number, radius: number, stops: readonly (readonly [number, string])[]): void => {
    const gradient = pen.createRadialGradient(x, y, 0, x, y, radius);
    for (const [at, color] of stops) gradient.addColorStop(at, color);
    pen.fillStyle = gradient;
    pen.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  };
  const cloud = (color: Rgb, strength: number): [number, string][] =>
    [0, 0.25, 0.5, 0.75, 1].map(at => [at, toCss(color, strength * Math.exp(-at * at * 4) * (1 - at))]);

  return {
    setScene: (nextScene, nextPalette) => {
      scene = nextScene;
      palette = nextPalette;
      drawn = null;
    },
    resize: (nextSize, pixelRatio) => {
      size = nextSize;
      ratio = pixelRatio;
      const [w, h] = [Math.max(1, Math.round(size.width * ratio)), Math.max(1, Math.round(size.height * ratio))];
      for (const target of [canvas, drawing]) {
        if (target.width !== w) target.width = w;
        if (target.height !== h) target.height = h;
      }
      drawn = null;
    },
    show: camera => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = palette ? toCss(palette.background) : '#000';
      context.fillRect(0, 0, canvas.width, canvas.height);
      if (!drawn) return;
      const scale = camera.zoom / drawn.zoom;
      context.setTransform(
        scale,
        0,
        0,
        scale,
        canvas.width / 2 + ((drawn.x - camera.x) * camera.zoom - (size.width / 2) * scale) * ratio,
        canvas.height / 2 + ((drawn.y - camera.y) * camera.zoom - (size.height / 2) * scale) * ratio,
      );
      context.drawImage(drawing, 0, 0);
    },
    redraw: (camera, light, chosen) => {
      if (!scene || !palette) return;
      drawn = camera;
      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.globalCompositeOperation = 'source-over';
      pen.fillStyle = toCss(palette.background);
      pen.fillRect(0, 0, drawing.width, drawing.height);
      pen.globalCompositeOperation = 'screen';
      const zoom = camera.zoom * ratio;
      const [offsetX, offsetY] = [drawing.width / 2 - camera.x * zoom, drawing.height / 2 - camera.y * zoom];
      const isOutside = (x: number, y: number, margin: number): boolean =>
        x < -margin || y < -margin || x > drawing.width + margin || y > drawing.height + margin;

      for (const { x, y, radius, color } of scene.nebulas) glow(x * zoom + offsetX, y * zoom + offsetY, radius * 2 * zoom, cloud(color, 0.6));

      const batches = new Map<string, Batch>();
      for (const line of readLines(scene.lines)) {
        const [x0, y0, x1, y1] = [line.x0 * zoom + offsetX, line.y0 * zoom + offsetY, line.x1 * zoom + offsetX, line.y1 * zoom + offsetY];
        if (isOutside(x0, y0, 60) && isOutside(x1, y1, 60)) continue;
        const full = ((line.width0 + line.width1) / 2) * zoom;
        const lit = Math.min(light[line.a] ?? 100, light[line.b] ?? 100) / 100;
        const alpha = Math.min(1, ((line.alpha0 + line.alpha1) / 2) * lit * Math.min(1, Math.max(0.3, full / ratio)) * 0.85);
        if (alpha < 0.03) continue;
        const width = step(Math.max(full, 0.9 * ratio), 0.5);
        const color = line.color.map(channel => step(channel, 1 / 12)) as unknown as Rgb;
        const css = toCss(color, step(alpha, 0.08));
        const key = `${css} ${width}`;
        let batch = batches.get(key);
        if (!batch) batches.set(key, (batch = { color: css, width, segments: [] }));
        batch.segments.push(x0, y0, x1, y1);
      }
      pen.lineCap = 'butt';
      for (const { color, width, segments } of batches.values()) {
        pen.strokeStyle = color;
        pen.lineWidth = width;
        pen.beginPath();
        for (let i = 0; i < segments.length; i += 4) {
          pen.moveTo(segments[i]!, segments[i + 1]!);
          pen.lineTo(segments[i + 2]!, segments[i + 3]!);
        }
        pen.stroke();
      }

      const white: Rgb = [1, 1, 1];
      for (let i = 0; i * DOT_FLOATS < scene.nodes.length; i++) {
        const at = i * DOT_FLOATS;
        const [x, y] = [scene.nodes[at]! * zoom + offsetX, scene.nodes[at + 1]! * zoom + offsetY];
        const radius = Math.max(1.6, scene.nodes[at + 2]! * camera.zoom ** 0.72) * ratio;
        if (isOutside(x, y, radius * 5)) continue;
        const color = scene.colors[i]!;
        const strength = Math.min(1, scene.nodes[at + 7]! * ((light[i] ?? 100) / 100));
        glow(x, y, radius * 4.5, [[0, toCss(color, 0.75 * strength)], [0.12, toCss(color, 0.5 * strength)], [0.4, toCss(color, 0.13 * strength)], [1, toCss(color, 0)]]);
        glow(x, y, radius, [[0, toCss(white, strength)], [0.4, toCss(white, 0.9 * strength)], [0.62, toCss(color, 0.8 * strength)], [1, toCss(color, 0)]]);
        if (i === chosen) {
          pen.strokeStyle = toCss(color);
          pen.lineWidth = 1.5 * ratio;
          pen.beginPath();
          pen.arc(x, y, radius * 2.55, 0, Math.PI * 2);
          pen.stroke();
        }
      }
    },
  };
};
