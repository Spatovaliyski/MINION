/** What the page and the desktop app share to look through a video: which moments show something, and sheets with them. */
import { chooseMoments, planSheet, SHEET_FONT, SHEET_JPEG_QUALITY, SHEET_LABEL_HEIGHT, splitMoments, videoTime, type VideoType } from '@orc/contracts';
import { openDecoder } from './decoder.ts';
import { drawingOn } from './draw.ts';
import { openPlayer } from './player.ts';
import type { ReadPart } from './samples.ts';

/** Agents get no more pixels of a picture than this. */
const FULL_SIDE = 2000;

export interface Signed {
  /** In milliseconds. */
  at: number;
  sign: Uint8Array;
}
export interface ScanOptions {
  /** By `performance.now()`. */
  until: number;
  /** When there is not enough time for all, take it from everywhere, instead of all up to some place. */
  isEven?: boolean;
  /** From 0 to 1. */
  onProgress?: ((part: number) => void) | undefined;
}
export interface Scanned {
  samples: Signed[];
  /** How far apart they are. */
  everyMs: number;
  untilMs: number;
}
type Draw = (context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) => void;

export interface VideoReader {
  width: number;
  height: number;
  durationMs: number;
  scan(fromMs: number, toMs: number, options: ScanOptions): Promise<Scanned>;
  /** Calls back for each of these moments, which are in order. */
  show(moments: readonly number[], onPicture: (place: number, draw: Draw) => void): Promise<void>;
  /** The time of the picture that stands there. */
  nearest(atMs: number): number;
  close(): void;
}

export interface VideoSource {
  type: VideoType;
  size: number;
  read: ReadPart;
  /** For the browser's own player. */
  url: string;
}

/** Does it with the decoder, and once more with the browser's own player where that fails. Rejects when neither can read it. */
export const withVideo = async <T>({ type, size, read, url }: VideoSource, signal: AbortSignal, work: (reader: VideoReader) => Promise<T>): Promise<T> => {
  const use = async (open: Promise<VideoReader>): Promise<T> => {
    const reader = await open;
    try {
      return await work(reader);
    } finally {
      reader.close();
    }
  };
  try {
    return await use(openDecoder(type, size, read, signal));
  } catch {
    signal.throwIfAborted();
    return use(openPlayer(url, signal));
  }
};

const jpegOf = (context: CanvasRenderingContext2D): Promise<Blob> =>
  new Promise((resolve, reject) => context.canvas.toBlob(file => (file ? resolve(file) : reject(new Error('This browser cannot write a picture'))), 'image/jpeg', SHEET_JPEG_QUALITY));

export interface Looked {
  sheets: { file: Blob; moments: number[] }[];
  everyMs: number;
  untilMs: number;
}

/** One moment in full size, or with `toMs` the moments of a stretch that show something, on sheets with their times. */
export const lookInto = async (reader: VideoReader, { fromMs, toMs, moments: count, ...options }: { fromMs: number; toMs: number | null; moments: number } & ScanOptions): Promise<Looked> => {
  const { width, height } = reader;
  if (toMs === null) {
    const scale = Math.min(1, FULL_SIDE / Math.max(width, height));
    const context = drawingOn(Math.round(width * scale), Math.round(height * scale));
    const at = reader.nearest(fromMs);
    await reader.show([at], (_, draw) => draw(context, 0, 0, context.canvas.width, context.canvas.height));
    return { sheets: [{ file: await jpegOf(context), moments: [Math.round(at)] }], everyMs: 0, untilMs: Math.round(fromMs) };
  }

  const { samples, everyMs, untilMs } = await reader.scan(fromMs, toMs, options);
  const chosen = chooseMoments(samples, count).map(place => samples[place]!.at);
  // A stretch that is shorter than one picture.
  const groups = splitMoments(chosen.length > 0 ? chosen : [reader.nearest(fromMs)]);
  const sheets = groups.map(moments => {
    const plan = planSheet(moments.length, width, height);
    const context = drawingOn(plan.width, plan.height);
    context.fillStyle = 'black';
    context.fillRect(0, 0, plan.width, plan.height);
    context.font = SHEET_FONT;
    context.textBaseline = 'middle';
    context.fillStyle = 'white';
    // Read by the agent, so it is no text of the page.
    for (const [i, { x, y }] of plan.cells.entries()) context.fillText(videoTime(moments[i]!), x + 8, y - SHEET_LABEL_HEIGHT / 2);
    return { moments, plan, context };
  });
  const places = sheets.flatMap(({ plan, context }) => plan.cells.map(cell => ({ cell, context })));
  await reader.show(groups.flat(), (place, draw) => {
    const { cell, context } = places[place]!;
    draw(context, cell.x, cell.y, cell.width, cell.height);
  });
  return {
    sheets: await Promise.all(sheets.map(async ({ moments, context }) => ({ file: await jpegOf(context), moments: moments.map(Math.round) }))),
    everyMs: Math.round(everyMs),
    untilMs: Math.round(untilMs),
  };
};
