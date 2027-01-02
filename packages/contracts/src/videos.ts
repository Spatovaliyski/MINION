import { z } from 'zod';
import { idSchema } from './common.ts';
import { MAX_PICTURE_BYTES, MAX_VIDEO_MS, MAX_VIDEO_SHEETS, MOMENTS_PER_SHEET } from './limits.ts';

export const videoTypeSchema = z.enum(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']);
export type VideoType = z.infer<typeof videoTypeSchema>;

/** How much of a file tells its type. */
export const VIDEO_SIGNATURE_BYTES = 64;

/** By the first bytes, as with pictures. Null for anything else, also for other kinds of video. */
export const videoTypeOf = (bytes: Uint8Array): VideoType | null => {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (text(4, 8) === 'ftyp') return text(8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) return null;
  const head = text(4, VIDEO_SIGNATURE_BYTES);
  return head.includes('webm') ? 'video/webm' : head.includes('matroska') ? 'video/x-matroska' : null;
};

/** Where the page sends the file, as it is. Answers with a `VideoUpload`. */
export const VIDEO_PATH = '/api/projects/:id/videos';
export const videoUploadUrl = (projectId: string): string => VIDEO_PATH.replace(':id', encodeURIComponent(projectId));
/** A form on another website can't send this type. */
export const VIDEO_CONTENT_TYPE = 'application/octet-stream';
export const videoUploadSchema = z.object({ id: idSchema });
export type VideoUpload = z.infer<typeof videoUploadSchema>;

const ms = z.number().int().min(0).max(MAX_VIDEO_MS);

/**
 * A video that comes with a message or a task. Its file was sent before. The page has looked through it and made
 * the overview: sheets with moments of it, each a picture in base64. What it says about the file is only told to agents.
 */
export const newVideoSchema = z.strictObject({
  id: idSchema,
  durationMs: ms.min(1),
  width: z.number().int().min(1).max(20_000),
  height: z.number().int().min(1).max(20_000),
  /** How far apart the pictures were that the moments were chosen from. */
  everyMs: ms,
  sheets: z
    .array(z.strictObject({ picture: z.base64().min(1).max(Math.ceil(MAX_PICTURE_BYTES / 3) * 4, 'A picture is too large'), moments: z.array(ms).min(1).max(MOMENTS_PER_SHEET) }))
    .min(1)
    .max(MAX_VIDEO_SHEETS),
});
export type NewVideo = z.infer<typeof newVideoSchema>;

// Times -------------------------------------------------------------------

/** As it stands on the sheets, such as 3:41.20. */
export const videoTime = (at: number): string => {
  const hundredths = Math.round(at / 10);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${Math.floor(hundredths / 6000)}:${two(Math.floor(hundredths / 100) % 60)}.${two(hundredths % 100)}`;
};

/** In milliseconds: 3:41.2, or seconds alone. Null for anything else. */
export const parseVideoTime = (text: string): number | null => {
  const found = /^(?:(\d{1,3}):([0-5]?\d)|(\d{1,5}))(\.\d{1,6})?$/.exec(text.trim());
  if (!found) return null;
  const [, minutes = '0', seconds, alone = '0', rest = '0'] = found;
  return Math.round((Number(minutes) * 60 + Number(seconds ?? alone) + Number(rest)) * 1000);
};

// Sheets ------------------------------------------------------------------

/** The strip above each moment, for its time. */
export const SHEET_LABEL_HEIGHT = 30;
export const SHEET_FONT = '600 20px system-ui, sans-serif';
export const SHEET_JPEG_QUALITY = 0.82;
const MAX_SHEET_SIDE = 1920;
/** Agents pay for the area: this is about 3,000 tokens. */
const MAX_SHEET_AREA = 2_300_000;

export interface SheetPlan {
  width: number;
  height: number;
  /** In the order of the moments. The strip for the time is right above each. */
  cells: { x: number; y: number; width: number; height: number }[];
}

/** The rows and columns that leave so many moments the most room, and never blow one up. */
export const planSheet = (count: number, width: number, height: number): SheetPlan => {
  const plans = Array.from({ length: count }, (_, i) => {
    const columns = i + 1;
    const rows = Math.ceil(count / columns);
    const labels = rows * SHEET_LABEL_HEIGHT;
    const scale = Math.min(1, MAX_SHEET_SIDE / (columns * width), (MAX_SHEET_SIDE - labels) / (rows * height), Math.sqrt(MAX_SHEET_AREA / (columns * width * rows * height)));
    return { columns, rows, width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
  });
  const best = plans.reduce((a, b) => (b.width > a.width ? b : a));
  return {
    width: best.columns * best.width,
    height: best.rows * (best.height + SHEET_LABEL_HEIGHT),
    cells: Array.from({ length: count }, (_, i) => ({
      x: (i % best.columns) * best.width,
      y: Math.floor(i / best.columns) * (best.height + SHEET_LABEL_HEIGHT) + SHEET_LABEL_HEIGHT,
      width: best.width,
      height: best.height,
    })),
  };
};

/** The moments of each sheet. */
export const splitMoments = <T>(moments: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(moments.length / MOMENTS_PER_SHEET) }, (_, i) => moments.slice(i * MOMENTS_PER_SHEET, (i + 1) * MOMENTS_PER_SHEET));

/** How many sheets the overview may have, by the length: nobody wants to pay for forty pictures of ten seconds. */
export const overviewSheets = (durationMs: number): number => Math.min(MAX_VIDEO_SHEETS, [15, 60, 180, 600].filter(seconds => durationMs > seconds * 1000).length + 1);

// Choosing moments --------------------------------------------------------

/** What is compared of a picture: brightness and both colours, each as a small square. */
export const SIGN_SIDE = 48;
const COLOUR_SIDE = SIGN_SIDE / 2;
export const SIGN_BYTES = SIGN_SIDE ** 2 + 2 * COLOUR_SIDE ** 2;

/** Of a picture that was drawn into a square of SIGN_SIDE, as a canvas gives its pixels. */
export const signOf = (rgba: ArrayLike<number>): Uint8Array => {
  const sign = new Uint8Array(SIGN_BYTES);
  const colours = new Float32Array(2 * COLOUR_SIDE ** 2);
  for (let at = 0; at < SIGN_SIDE ** 2; at++) {
    const [r, g, b] = [rgba[at * 4]!, rgba[at * 4 + 1]!, rgba[at * 4 + 2]!];
    const light = 0.299 * r + 0.587 * g + 0.114 * b;
    sign[at] = light;
    const small = (Math.floor(at / SIGN_SIDE) >> 1) * COLOUR_SIDE + ((at % SIGN_SIDE) >> 1);
    colours[small]! += (b - light) * 0.141;
    colours[COLOUR_SIDE ** 2 + small]! += (r - light) * 0.178;
  }
  for (const [i, colour] of colours.entries()) sign[SIGN_SIDE ** 2 + i] = 128 + colour;
  return sign;
};

/** What compressing a video changes in a picture that stands still. */
const NOISE = 6;
/** Below it, two pictures show the same: a pointer that moved is no news. */
const SAME = 0.05;

/** 0: the same. A new page of an app has about 10. At `limit` it stops counting, where more makes no difference. */
export const differenceOf = (a: Uint8Array, b: Uint8Array, limit = Infinity): number => {
  const enough = limit * a.length;
  let sum = 0;
  for (let i = 0; i < a.length && sum < enough; i++) {
    const by = Math.abs(a[i]! - b[i]!);
    if (by > NOISE) sum += by - NOISE;
  }
  return sum / a.length;
};

/**
 * Chooses up to `count` of these pictures, which are in the order of their time: first those that look like nothing chosen
 * before, so a short flicker comes before a page that was there already, then those that differ from what was chosen around
 * them. Far ones come before near ones. A video that stands still gives few. Returns their places, in order.
 */
export const chooseMoments = (samples: readonly { at: number; sign: Uint8Array }[], count: number): number[] => {
  if (samples.length === 0 || count < 1) return [];
  const chosen = [0];
  const length = samples.at(-1)!.at - samples[0]!.at;
  const fair = Math.max(1, length / count);
  const [values, changes, spread] = [new Float64Array(samples.length), new Float64Array(samples.length), new Float64Array(samples.length)];
  /** How much each differs from the one chosen so far that is most like it. */
  const novelty = new Float64Array(samples.length).fill(Infinity);
  const compare = (place: number): void => samples.forEach(({ sign }, i) => (novelty[i] = Math.min(novelty[i]!, differenceOf(sign, samples[place]!.sign, novelty[i]!))));

  /** What each sample between two chosen ones would add. */
  const weigh = (from: number, to: number | undefined): void => {
    const [before, after] = [samples[from]!, to === undefined ? null : samples[to]!];
    for (let i = from + 1; i < (to ?? samples.length); i++) {
      const { at, sign } = samples[i]!;
      const news = Math.min(differenceOf(sign, before.sign), after ? differenceOf(sign, after.sign) : Infinity);
      const apart = Math.min(1, Math.min(at - before.at, after ? after.at - at : Infinity) / fair);
      changes[i] = news < SAME ? 0 : Math.sqrt(news) * 0.15 * (0.1 + apart);
      spread[i] = 0.5 + 0.5 * apart;
    }
  };
  compare(0);
  weigh(0, undefined);

  while (chosen.length < count) {
    let best = 0;
    for (let i = 1; i < values.length; i++) values[i] = changes[i] === 0 ? 0 : changes[i]! + Math.sqrt(novelty[i]!) * spread[i]!;
    for (let i = 1; i < values.length; i++) if (values[i]! > values[best]!) best = i;
    if (values[best]! <= 0) break;
    const place = chosen.findIndex(other => other > best);
    const next = place === -1 ? undefined : chosen[place];
    const last = chosen[(place === -1 ? chosen.length : place) - 1]!;
    // Where it began to look like that.
    while (best - 1 > last && values[best - 1]! > 0 && differenceOf(samples[best - 1]!.sign, samples[best]!.sign) < SAME) best--;
    changes[best] = 0;
    compare(best);
    chosen.push(best);
    chosen.sort((a, b) => a - b);
    weigh(last, best);
    weigh(best, next);
  }
  return chosen;
};

// Looking again -----------------------------------------------------------

/** What somebody wants to see of a video file on this computer. */
export interface VideoLook {
  file: string;
  type: VideoType;
  fromMs: number;
  /** Null: only the moment at `fromMs`, in full size. */
  toMs: number | null;
  /** At most this many. */
  moments: number;
}

export interface VideoSeen {
  /** Each a JPEG file in base64, and the times of its moments in reading order. */
  sheets: { picture: string; moments: number[] }[];
  /** Whether the times stand on the sheets too. */
  isLabelled: boolean;
  /** How far apart the pictures were that they were chosen from. */
  everyMs: number;
  /** How far it got before its time was over. */
  untilMs: number;
}
