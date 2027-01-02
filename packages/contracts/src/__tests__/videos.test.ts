import { describe, expect, it } from 'vitest';
import { chooseMoments, differenceOf, MAX_VIDEO_MS, MAX_VIDEO_SHEETS, MOMENTS_PER_SHEET, overviewSheets, parseVideoTime, planSheet, SHEET_LABEL_HEIGHT, SIGN_SIDE, signOf, splitMoments, videoTime, videoTypeOf, videoUploadUrl } from '../index.ts';

const bytes = (text: string) => Uint8Array.from(text, char => char.charCodeAt(0));

describe('videoTypeOf', () => {
  it('goes by the first bytes', () => {
    expect(videoTypeOf(bytes('\0\0\0\x18ftypisom....'))).toBe('video/mp4');
    expect(videoTypeOf(bytes('\0\0\0\x14ftypqt  ....'))).toBe('video/quicktime');
    expect(videoTypeOf(bytes('\x1a\x45\xdf\xa3\x9f\x42\x82\x84webm'))).toBe('video/webm');
    expect(videoTypeOf(bytes('\x1a\x45\xdf\xa3\xa3\x42\x82\x88matroska'))).toBe('video/x-matroska');
    for (const other of ['', 'ftyp', '\x1a\x45\xdf\xa3 something', 'RIFF....AVI ', '#EXTM3U\nhttp://x', '\x89PNG\r\n\x1a\n']) expect(videoTypeOf(bytes(other))).toBeNull();
  });
});

describe('videoUploadUrl', () => {
  it('keeps a strange id in its place', () => {
    expect(videoUploadUrl('../x')).toBe('/api/projects/..%2Fx/videos');
  });
});

describe('times', () => {
  it('reads what it writes', () => {
    for (const at of [0, 50, 7_330, 59_990, 60_000, 221_160, MAX_VIDEO_MS]) expect(parseVideoTime(videoTime(at))).toBe(at);
    expect(videoTime(59_999)).toBe('1:00.00');
  });

  it.each([['3:41.2', 221_200], ['221.2', 221_200], [' 90 ', 90_000], ['0:05', 5_000], ['75:00', 4_500_000]])('understands %s', (text, at) => {
    expect(parseVideoTime(text)).toBe(at);
  });

  it.each(['', '-1', '1:60', '1:2:3', '1e3', 'NaN', 'Infinity', '0x10', '1,5', '.5', '5.', '3:41.2; x', '9'.repeat(30)])('refuses %j', text => {
    expect(parseVideoTime(text)).toBeNull();
  });
});

describe('planSheet', () => {
  it.each([[1920, 1080, 3], [1080, 2340, 5], [1000, 1000, 3]])('leaves nine moments of %i x %i the most room', (width, height, columns) => {
    const plan = planSheet(9, width, height);
    expect(new Set(plan.cells.map(({ x }) => x)).size).toBe(columns);
    expect(Math.max(plan.width, plan.height)).toBeLessThanOrEqual(1920);
    // What agents pay for it, as Claude counts.
    expect((plan.width * plan.height) / 750).toBeLessThan(3_300);
    const { width: w, height: h } = plan.cells[0]!;
    expect(Math.abs(w / h - width / height)).toBeLessThan(0.02);
    for (const { x, y } of plan.cells) expect([x + w <= plan.width, y >= SHEET_LABEL_HEIGHT && y + h <= plan.height]).toEqual([true, true]);
  });

  it('does not blow up a small one', () => {
    expect(planSheet(1, 320, 180)).toMatchObject({ width: 320, height: 180 + SHEET_LABEL_HEIGHT });
  });
});

describe('overviewSheets', () => {
  it('grows with the length, up to an end', () => {
    expect([10, 60, 120, 300, 1800].map(seconds => overviewSheets(seconds * 1000))).toEqual([1, 2, 3, 4, MAX_VIDEO_SHEETS]);
  });
});

describe('splitMoments', () => {
  it('fills one sheet after the other', () => {
    expect(splitMoments(Array.from({ length: MOMENTS_PER_SHEET + 1 }, (_, i) => i)).map(({ length }) => length)).toEqual([MOMENTS_PER_SHEET, 1]);
    expect(splitMoments([])).toEqual([]);
  });
});

describe('chooseMoments', () => {
  /** A picture of this brightness, with a square of another one in the middle. */
  const sign = (light: number, square = light, side = 12): Uint8Array =>
    signOf(Array.from({ length: SIGN_SIDE ** 2 * 4 }, (_, i) => {
      const at = i >> 2;
      const isIn = [at % SIGN_SIDE, Math.floor(at / SIGN_SIDE)].every(place => place >= 18 && place < 18 + side);
      return isIn ? square : light;
    }));
  const filmOf = (seconds: number, look: (at: number) => Uint8Array, step = 50) => Array.from({ length: (seconds * 1000) / step }, (_, i) => ({ at: i * step, sign: look(i * step) }));
  const timesOf = (film: ReturnType<typeof filmOf>, count: number) => chooseMoments(film, count).map(place => film[place]!.at);

  it('finds a flicker of a tenth of a second in five minutes', () => {
    const film = filmOf(300, at => (at >= 221_100 && at < 221_200 ? sign(250, 20) : sign(250)));
    expect(timesOf(film, 9)).toEqual([0, 221_100, 221_200]);
  });

  it('finds it also between many pages that change', () => {
    const pages = [0, 60, 120, 180, 240].map(light => sign(light));
    const film = filmOf(100, at => (at >= 71_100 && at < 71_200 ? sign(120, 20) : pages[Math.floor(at / 5_000) % 5]!));
    const found = timesOf(film, 18);
    expect(found).toHaveLength(18);
    expect(found.some(at => at >= 71_100 && at < 71_200)).toBe(true);
    expect(found).toEqual(found.toSorted((a, b) => a - b));
  });

  it('gives few for one that stands still, also with the noise of its compression', () => {
    const noisy = (at: number) => sign(120).map((value, i) => value + ((at * 7 + i * 13) % 5) - 2);
    expect(timesOf(filmOf(60, noisy), 18)).toEqual([0]);
    expect(chooseMoments([], 9)).toEqual([]);
  });

  it('sees a change of colour alone', () => {
    const flat = (r: number, g: number, b: number) => signOf(Array.from({ length: SIGN_SIDE ** 2 }, () => [r, g, b, 255]).flat());
    // Equally bright.
    expect(differenceOf(flat(200, 0, 0), flat(0, 102, 0))).toBeGreaterThan(1);
  });
});
