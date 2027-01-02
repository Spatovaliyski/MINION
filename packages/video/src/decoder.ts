/**
 * Reads a video with the browser's decoder, without playing it: every picture of a stretch, many times faster than it lasts.
 * Needs a file that `samples.ts` understands, and a page that came over HTTPS or from this computer.
 */
import { SIGN_BYTES, SIGN_SIDE, type VideoType } from '@orc/contracts';
import { createSigner } from './draw.ts';
import type { Scanned, ScanOptions, Signed, VideoReader } from './reader.ts';
import { readAhead, readTrack, type ReadPart, type Sample, type Track } from './samples.ts';

/** Pictures that follow each other faster than this are not compared one by one. */
const STEP_US = 30_000;
/** One decoder does not keep the processor busy. The computer still has other things to do. */
const MAX_DECODERS = 4;
const CORES_EACH = 4;
/** What one decoder does before it takes the next part. */
const PART_US = 8_000_000;
const MAX_WAITING = 24;
const CHUNK_BYTES = 4 * 1024 * 1024;

/** Each decoder's own. */
interface Room {
  pixels: Uint8Array<ArrayBuffer>;
  signDrawn: ReturnType<typeof createSigner>;
}
const createRoom = (): Room => ({ pixels: new Uint8Array(), signDrawn: createSigner() });

/** Averages over every part of the picture, so that also something small counts. Of every third pixel, which is fast enough. */
const shrink = (source: Uint8Array, { offset, stride }: PlaneLayout, width: number, height: number, side: number, target: Uint8Array, at: number, gap = 1, skip = 0): void => {
  for (let row = 0; row < side; row++) {
    const top = Math.floor((row * height) / side);
    const bottom = Math.max(top + 1, Math.floor(((row + 1) * height) / side));
    for (let column = 0; column < side; column++) {
      const left = Math.floor((column * width) / side);
      const right = Math.max(left + 1, Math.floor(((column + 1) * width) / side));
      let sum = 0;
      let count = 0;
      for (let y = top; y < bottom; y += 3) {
        for (let x = left; x < right; x += 3) {
          sum += source[offset + skip + y * stride + x * gap]!;
          count++;
        }
      }
      target[at + row * side + column] = sum / count;
    }
  }
};

/** From the picture as the decoder has it, which is much faster than drawing it. */
const signFrame = async (frame: VideoFrame, room: Room): Promise<Uint8Array> => {
  const { format, visibleRect } = frame;
  if (!visibleRect || (format !== 'I420' && format !== 'NV12')) return room.signDrawn(frame);
  const bytes = frame.allocationSize();
  if (room.pixels.length < bytes) room.pixels = new Uint8Array(bytes);
  const { pixels } = room;
  const [light, blue, red] = await frame.copyTo(pixels);
  const { width, height } = visibleRect;
  const sign = new Uint8Array(SIGN_BYTES);
  const half = SIGN_SIDE / 2;
  shrink(pixels, light!, width, height, SIGN_SIDE, sign, 0);
  // One has a plane for each colour, the other both in one.
  const isSplit = format === 'I420';
  shrink(pixels, blue!, width >> 1, height >> 1, half, sign, SIGN_SIDE ** 2, isSplit ? 1 : 2);
  shrink(pixels, isSplit ? red! : blue!, width >> 1, height >> 1, half, sign, SIGN_SIDE ** 2 + half ** 2, isSplit ? 1 : 2, isSplit ? 0 : 1);
  return sign;
};

/** Files count in microseconds. Without rounding, one picture in a hundred comes back a hair before itself and is not found. */
export const usOf = (ms: number): number => Math.round(ms * 1000);

/** From the last picture before `fromUs` that stands on its own, up to all that show before `toUs`. */
export const stretchOf = (samples: readonly Sample[], fromUs: number, toUs: number): Sample[] => {
  let first = samples.findIndex(({ isKey }) => isKey);
  let last = first;
  samples.forEach(({ at, isKey }, i) => {
    if (isKey && at <= fromUs && i > first) first = i;
    if (at <= toUs) last = i;
  });
  return samples.slice(first, Math.max(last, first) + 1);
};

/** Parts that each begin with a picture that stands on its own. */
export const partsOf = (samples: readonly Sample[], partUs = PART_US): Sample[][] => {
  const parts: Sample[][] = [];
  for (const sample of samples) {
    const last = parts.at(-1);
    if (!last || (sample.isKey && sample.at - last[0]!.at >= partUs)) parts.push([sample]);
    else last.push(sample);
  }
  return parts;
};

/** All places up to `count`, the far ones first, so that stopping at any time leaves them evenly spread. */
export const coarseToFine = (count: number): number[] => {
  const places = count > 0 ? [0] : [];
  for (let step = 2 ** Math.ceil(Math.log2(Math.max(1, count))); step >= 1; step /= 2) for (let at = step; at < count; at += 2 * step) places.push(at);
  return places;
};

const gapOf = (samples: readonly Signed[]): number => (samples.length > 1 ? (samples.at(-1)!.at - samples[0]!.at) / (samples.length - 1) : 0);

export const openDecoder = async (type: VideoType, size: number, read: ReadPart, signal: AbortSignal): Promise<VideoReader> => {
  if (typeof VideoDecoder === 'undefined') throw new Error('This browser has no decoder');
  const track = await readTrack(type, read, size);
  const usual: VideoDecoderConfig = { codec: track.codec, ...(track.description && { description: track.description }) };
  // Pictures in the computer's own memory can be read much faster than those of the graphics card.
  const choices: VideoDecoderConfig[] = [{ ...usual, hardwareAcceleration: 'prefer-software' }, usual];
  let config: VideoDecoderConfig | null = null;
  for (const choice of choices) if (!config && (await VideoDecoder.isConfigSupported(choice)).supported) config = choice;
  if (!config) throw new Error(`This computer cannot read ${track.codec}`);
  const chosen = config;
  const { samples, turn } = track;
  const times = samples.map(({ at }) => at).sort((a, b) => a - b);
  const keys = samples.filter(({ isKey }) => isKey);

  /** Decodes these and hands out the pictures one after the other, in the order in which they show. `take` answers false to end it. */
  const decode = async (wanted: readonly Sample[], take: (frame: VideoFrame) => boolean | Promise<boolean>): Promise<void> => {
    const source = readAhead(read, size, CHUNK_BYTES);
    const frames: VideoFrame[] = [];
    let failed: Error | null = null;
    let wake = () => {};
    const decoder = new VideoDecoder({
      output: frame => {
        frames.push(frame);
        wake();
      },
      error: error => {
        failed = error;
        wake();
      },
    });
    decoder.addEventListener('dequeue', () => wake());
    let isOn = true;
    const takeAll = async (): Promise<void> => {
      for (let frame = frames.shift(); frame; frame = frames.shift()) {
        try {
          if (isOn) isOn = await take(frame);
        } finally {
          frame.close();
        }
      }
    };
    const next = async (): Promise<void> => {
      await new Promise<void>(done => (wake = done));
      await takeAll();
    };
    try {
      decoder.configure(chosen);
      for (const { at, offset, size: bytes, isKey } of wanted) {
        signal.throwIfAborted();
        if (!isOn || failed) break;
        decoder.decode(new EncodedVideoChunk({ type: isKey ? 'key' : 'delta', timestamp: at, data: await source.at(offset, bytes) }));
        await takeAll();
        while (isOn && !failed && decoder.decodeQueueSize > MAX_WAITING) await next();
      }
      let isOver = !isOn || failed !== null;
      if (!isOver) {
        const end = () => {
          isOver = true;
          wake();
        };
        decoder.flush().then(end, end);
      }
      // A graphics card has room for a few pictures only, and waits until somebody takes them.
      while (isOn && !isOver) await next();
      await takeAll();
      if (failed) throw failed as Error;
    } finally {
      for (const frame of frames) frame.close();
      if (decoder.state !== 'closed') decoder.close();
    }
  };

  /** The pictures that stand on their own: soon done, and all over the video. */
  const scanKeys = async (until: number): Promise<Signed[]> => {
    const room = createRoom();
    const found: Signed[] = [];
    await decode(keys, async frame => {
      found.push({ at: frame.timestamp / 1000, sign: await signFrame(frame, room) });
      return performance.now() < until;
    });
    return found;
  };

  const scan = async (fromMs: number, toMs: number, { until, isEven = false, onProgress }: ScanOptions): Promise<Scanned> => {
    const begun = performance.now();
    const parts = partsOf(stretchOf(samples, usOf(fromMs), usOf(toMs))).map(part => ({ part, found: [] as Signed[], isDone: false }));
    const order = isEven ? coarseToFine(parts.length) : parts.map((_, i) => i);
    const spread = isEven && parts.length > 1 ? await scanKeys(until) : [];
    let next = 0;
    let done = 0;
    const work = async (): Promise<void> => {
      const room = createRoom();
      for (let one = parts[order[next++] ?? -1]; one && performance.now() < until; one = parts[order[next++] ?? -1]) {
        const { part, found } = one;
        let last = -Infinity;
        let isCut = false;
        await decode(part, async frame => {
          const at = frame.timestamp;
          isCut = performance.now() > until;
          if (isCut || at < usOf(fromMs) || at > usOf(toMs) || at - last < STEP_US) return !isCut;
          last = at;
          found.push({ at: at / 1000, sign: await signFrame(frame, room) });
          onProgress?.(Math.min(1, Math.max(done / parts.length, (performance.now() - begun) / (until - begun))));
          return true;
        });
        if (isCut) return;
        one.isDone = true;
        done++;
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(MAX_DECODERS, Math.floor((navigator.hardwareConcurrency || 1) / CORES_EACH))) }, work));

    const cut = parts.findIndex(({ isDone }) => !isDone);
    if (cut === -1) {
      const found = parts.flatMap(one => one.found);
      return { samples: found, everyMs: gapOf(found), untilMs: toMs };
    }
    if (isEven) {
      const found = [...new Map([...spread, ...parts.flatMap(one => one.found)].map(one => [one.at, one])).values()].sort((a, b) => a.at - b.at);
      return { samples: found, everyMs: gapOf(spread), untilMs: toMs };
    }
    // What lies behind a part that was not finished would hide the hole.
    const found = parts.slice(0, cut + 1).flatMap(one => one.found);
    return { samples: found, everyMs: gapOf(found), untilMs: found.at(-1)?.at ?? fromMs };
  };

  const reader: VideoReader = {
    width: 0,
    height: 0,
    durationMs: Math.round((times.at(-1)! + (times.at(-1)! - times[0]!) / Math.max(1, times.length - 1)) / 1000),
    scan,
    show: async (moments, onPicture) => {
      const isBetween = (from: number, to: number) => keys.some(({ at }) => at > usOf(from) && at <= usOf(to));
      for (let next = 0; next < moments.length; ) {
        let end = next;
        // Up to the place from where it is faster to begin anew.
        while (end + 1 < moments.length && !isBetween(moments[end]!, moments[end + 1]!)) end++;
        const first = next;
        await decode(stretchOf(samples, usOf(moments[first]!), usOf(moments[end]!)), frame => {
          if (next <= end && frame.timestamp >= usOf(moments[next]!)) {
            onPicture(next++, (context, x, y, width, height) => {
              const [across, down] = turn === 90 || turn === 270 ? [height, width] : [width, height];
              context.save();
              context.translate(x + width / 2, y + height / 2);
              context.rotate((turn * Math.PI) / 180);
              context.drawImage(frame, -across / 2, -down / 2, across, down);
              context.restore();
            });
          }
          return next <= end;
        });
        if (next <= end) throw new Error('A picture is missing');
      }
    },
    nearest: atMs => (times.findLast(at => at <= usOf(atMs) + 500) ?? times[0]!) / 1000,
    close: () => {},
  };
  // The file says how large the pictures are in several places, which don't always agree.
  await decode(stretchOf(samples, 0, 0), ({ displayWidth, displayHeight }) => {
    [reader.width, reader.height] = turn === 90 || turn === 270 ? [displayHeight, displayWidth] : [displayWidth, displayHeight];
    return false;
  });
  if (reader.width === 0) throw new Error('The first picture cannot be read');
  return reader;
};
