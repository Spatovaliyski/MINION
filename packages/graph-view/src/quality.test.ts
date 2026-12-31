import { expect, it } from 'vitest';
import { createQuality } from './quality.ts';

const feed = (quality: ReturnType<typeof createQuality>, ms: (scale: number) => number, frames = 600): number => {
  for (let i = 0; i < frames; i++) quality.frame(ms(quality.scale()));
  return quality.scale();
};

it('leaves a fast machine alone', () => {
  expect(feed(createQuality(), () => 16.7)).toBe(1);
});

it('draws fewer pixels when that helps', () => {
  expect(feed(createQuality(), scale => 45 * scale * scale)).toBe(0.75);
  expect(feed(createQuality(), scale => 80 * scale * scale)).toBe(0.5);
});

it('goes back to sharp when it does not help, as on a phone that holds every page at 30 frames', () => {
  expect(feed(createQuality(), () => 33.4)).toBe(1);
});

it('ignores single gaps, such as a tab that was in the background', () => {
  const quality = createQuality();
  for (let i = 0; i < 300; i++) quality.frame(i % 50 ? 16 : 3000);
  expect(quality.scale()).toBe(1);
});
