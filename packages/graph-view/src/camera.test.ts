import { describe, expect, it } from 'vitest';
import { boundsOf, fitCamera, interpolateCamera, panCamera, toScreen, toWorld, zoomAt, type Camera } from './camera.ts';

const VIEW = { width: 800, height: 600 };
const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const camera: Camera = { x: 40, y: -20, zoom: 1.5 };

describe('camera', () => {
  it('turns a screen point into a world point and back', () => {
    const world = toWorld(camera, VIEW, 123, 456);
    const screen = toScreen(camera, VIEW, world.x, world.y);
    expect(screen.x).toBeCloseTo(123);
    expect(screen.y).toBeCloseTo(456);
  });

  it('keeps the world point under the pointer when zooming', () => {
    const before = toWorld(camera, VIEW, 700, 50);
    const after = toWorld(zoomAt(camera, VIEW, 700, 50, 2, { min: 0.1, max: 4 }), VIEW, 700, 50);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('does not move at the zoom limit', () => {
    const limit = { min: 0.1, max: 1.5 };
    expect(zoomAt(camera, VIEW, 700, 50, 3, limit)).toEqual(camera);
  });

  it('follows the finger when panning', () => {
    const moved = panCamera(camera, 30, -15);
    const point = toScreen(moved, VIEW, 0, 0);
    const old = toScreen(camera, VIEW, 0, 0);
    expect(point.x - old.x).toBeCloseTo(30);
    expect(point.y - old.y).toBeCloseTo(-15);
  });

  it('fits the bounds inside the insets', () => {
    const insets = { top: 100, right: 20, bottom: 40, left: 60 };
    const fitted = fitCamera({ minX: -500, minY: -100, maxX: 300, maxY: 700 }, VIEW, insets, 2);
    const topLeft = toScreen(fitted, VIEW, -500, -100);
    const bottomRight = toScreen(fitted, VIEW, 300, 700);
    expect(topLeft.x).toBeGreaterThanOrEqual(60 - 1e-6);
    expect(topLeft.y).toBeGreaterThanOrEqual(100 - 1e-6);
    expect(bottomRight.x).toBeLessThanOrEqual(780 + 1e-6);
    expect(bottomRight.y).toBeLessThanOrEqual(560 + 1e-6);
  });

  it('fits a single point, and a view without size, to finite values', () => {
    const point = { minX: 5, minY: 5, maxX: 5, maxY: 5 };
    expect(fitCamera(point, VIEW, NO_INSETS, 1.4)).toEqual({ x: 5, y: 5, zoom: 1.4 });
    const nothing = fitCamera(point, { width: 0, height: 0 }, { ...NO_INSETS, left: 90 }, 1);
    expect(Object.values(nothing).every(Number.isFinite)).toBe(true);
    expect(nothing.zoom).toBeGreaterThan(0);
  });

  it('finds bounds, with nothing at the origin for an empty graph', () => {
    expect(boundsOf(new Float32Array([1, 2, -3, 8]))).toEqual({ minX: -3, minY: 2, maxX: 1, maxY: 8 });
    expect(boundsOf(new Float32Array(0))).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  });

  it('ends a movement exactly on its target', () => {
    const target = { x: 9, y: 8, zoom: 0.4 };
    expect(interpolateCamera(camera, target, 1)).toEqual(target);
    expect(interpolateCamera(camera, target, 0)).toEqual(camera);
  });
});
