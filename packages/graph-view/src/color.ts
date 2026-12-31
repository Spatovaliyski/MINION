export type Rgb = readonly [number, number, number];
export type Rgba = readonly [number, number, number, number];

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Channels from 0 to 1. Throws on other notations, such as an unresolved `var()`. */
export const parseColor = (text: string): Rgba => {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)?.[1];
  if (hex) {
    const full = hex.length < 6 ? [...hex].map(digit => digit + digit).join('') : hex;
    const channel = (at: number): number => parseInt(full.slice(at, at + 2), 16) / 255;
    return [channel(0), channel(2), channel(4), full.length === 8 ? channel(6) : 1];
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(value)?.[1]?.split(/[\s,/]+/).filter(Boolean) ?? [];
  const numbers = parts.map((part, i) => (part.endsWith('%') ? parseFloat(part) / 100 : Number(part) / (i < 3 ? 255 : 1)));
  if ((numbers.length === 3 || numbers.length === 4) && numbers.every(Number.isFinite)) {
    const [r, g, b, a = 1] = numbers as [number, number, number, number?];
    return [clamp01(r), clamp01(g), clamp01(b), clamp01(a)];
  }
  throw new Error(`Not a colour the graph can use: "${text}"`);
};

export const mixRgb = (a: Rgb | Rgba, b: Rgb | Rgba, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export const toCss = (color: Rgb | Rgba, alpha = 1): string =>
  `rgba(${Math.round(color[0] * 255)},${Math.round(color[1] * 255)},${Math.round(color[2] * 255)},${alpha})`;
