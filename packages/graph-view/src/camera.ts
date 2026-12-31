import type { Insets } from './types.ts';

/** `x`, `y` is the world point in the middle of the view; `zoom` is CSS pixels per world unit. */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Point {
  x: number;
  y: number;
}

export const toScreen = (camera: Camera, view: Size, x: number, y: number): Point => ({
  x: (x - camera.x) * camera.zoom + view.width / 2,
  y: (y - camera.y) * camera.zoom + view.height / 2,
});

export const toWorld = (camera: Camera, view: Size, x: number, y: number): Point => ({
  x: (x - view.width / 2) / camera.zoom + camera.x,
  y: (y - view.height / 2) / camera.zoom + camera.y,
});

export const panCamera = (camera: Camera, dx: number, dy: number): Camera => ({
  ...camera,
  x: camera.x - dx / camera.zoom,
  y: camera.y - dy / camera.zoom,
});

/** Zooms so that the world point under the screen point stays there. */
export const zoomAt = (camera: Camera, view: Size, x: number, y: number, factor: number, limit: { min: number; max: number }): Camera => {
  const zoom = Math.min(limit.max, Math.max(limit.min, camera.zoom * factor));
  if (zoom === camera.zoom) return camera;
  const anchor = toWorld(camera, view, x, y);
  return { x: anchor.x - (x - view.width / 2) / zoom, y: anchor.y - (y - view.height / 2) / zoom, zoom };
};

export const boundsOf = (points: Float32Array): Bounds => {
  if (points.length < 2) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < points.length; i += 2) {
    bounds.minX = Math.min(bounds.minX, points[i]!);
    bounds.maxX = Math.max(bounds.maxX, points[i]!);
    bounds.minY = Math.min(bounds.minY, points[i + 1]!);
    bounds.maxY = Math.max(bounds.maxY, points[i + 1]!);
  }
  return bounds;
};

export const fitCamera = (bounds: Bounds, view: Size, insets: Insets, maxZoom: number): Camera => {
  // A hidden host has no size. The camera must stay usable, because it is reused once the host appears.
  const width = Math.max(1, view.width - insets.left - insets.right);
  const height = Math.max(1, view.height - insets.top - insets.bottom);
  const zoom = Math.min(maxZoom, width / Math.max(1e-6, bounds.maxX - bounds.minX), height / Math.max(1e-6, bounds.maxY - bounds.minY));
  return {
    x: (bounds.minX + bounds.maxX) / 2 - (insets.left - insets.right) / 2 / zoom,
    y: (bounds.minY + bounds.maxY) / 2 - (insets.top - insets.bottom) / 2 / zoom,
    zoom,
  };
};

/** Zoom moves in equal ratios, so it looks steady over a long way. */
export const interpolateCamera = (from: Camera, to: Camera, t: number): Camera => {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const eased = 1 - (1 - t) ** 3;
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
    zoom: from.zoom * (to.zoom / from.zoom) ** eased,
  };
};
