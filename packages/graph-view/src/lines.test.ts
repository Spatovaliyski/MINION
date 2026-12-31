import { describe, expect, it } from 'vitest';
import { createLineBuffer, readLines, type LinePoint } from './lines.ts';

const point = (x: number, y: number, extra: Partial<LinePoint> = {}): LinePoint => ({ x, y, width: 2, alpha: 0.5, color: [0.2, 0.4, 1], depth: 0.25, ...extra });
/** The two corners the vertex shader makes at one end of a segment. */
const corners = (x: number, y: number, nx: number, ny: number, half: number) => [x + nx * half, y + ny * half, x - nx * half, y - ny * half];

describe('line buffer', () => {
  it('keeps what was written', () => {
    const lines = createLineBuffer(1);
    lines.add([point(0, 0), point(10, 0, { width: 6, alpha: 1 })], 3, 70000 % 65536);
    const [segment] = [...readLines(lines)];
    expect(segment).toMatchObject({ x0: 0, y0: 0, x1: 10, y1: 0, a: 3, b: 4464 });
    expect(segment!.width0).toBeCloseTo(2, 2);
    expect(segment!.width1).toBeCloseTo(6, 2);
    expect(segment!.alpha1).toBeCloseTo(1, 3);
    expect(segment!.color[1]).toBeCloseTo(0.4, 2);
  });

  it('joins neighbouring segments on the same two corners, so no dot shows at the joint', () => {
    const lines = createLineBuffer();
    lines.add([point(0, 0), point(10, 0), point(14, 9), point(3, 12)], 0, 0);
    const segments = [...readLines(lines)];
    expect(segments).toHaveLength(3);
    for (let i = 1; i < segments.length; i++) {
      const [before, after] = [segments[i - 1]!, segments[i]!];
      const end = corners(before.x1, before.y1, before.nx1, before.ny1, 3);
      corners(after.x0, after.y0, after.nx0, after.ny0, 3).forEach((value, at) => expect(value).toBeCloseTo(end[at]!, 3));
    }
  });

  it('does not throw a spike where a line turns back', () => {
    const lines = createLineBuffer();
    lines.add([point(0, 0), point(10, 0), point(0, 0.01)], 0, 0);
    for (const { nx0, ny0, nx1, ny1 } of readLines(lines)) {
      expect(Math.hypot(nx0, ny0)).toBeLessThan(1.8);
      expect(Math.hypot(nx1, ny1)).toBeLessThan(1.8);
      expect([nx0, ny0, nx1, ny1].every(Number.isFinite)).toBe(true);
    }
  });

  it('skips points without distance and grows as needed', () => {
    const lines = createLineBuffer(2);
    lines.add([point(1, 1), point(1, 1)], 0, 0);
    expect(lines.count).toBe(0);
    for (let i = 0; i < 40; i++) lines.add([point(i, 0), point(i, 5), point(i, 5), point(i, 9)], i, i);
    expect(lines.count).toBe(80);
    expect([...readLines(lines)][79]!.a).toBe(39);
    lines.clear();
    expect(lines.count).toBe(0);
  });
});
