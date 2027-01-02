/** Reads a video with the browser's own player, which has to jump from place to place: slower, and it sees less. But it plays whatever the browser can. */
import { coarseToFine } from './decoder.ts';
import { createSigner } from './draw.ts';
import type { VideoReader } from './reader.ts';

const MIN_STEP_MS = 100;
const MAX_SAMPLES = 400;
/** A file that is no video after all can leave the browser silent. */
const STEP_TIMEOUT_MS = 10_000;
/** Far behind any end. */
const VERY_LATE_MS = 1e10;

export const openPlayer = async (url: string, signal: AbortSignal): Promise<VideoReader> => {
  const video = document.createElement('video');
  const once = (name: string, act: () => void): Promise<void> =>
    new Promise((resolve, reject) => {
      const stop = (end: () => void) => () => {
        clearTimeout(late);
        video.removeEventListener(name, done);
        video.removeEventListener('error', failed);
        signal.removeEventListener('abort', failed);
        end();
      };
      const done = stop(resolve);
      const failed = stop(() => reject(new Error('The video cannot be read')));
      const late = setTimeout(failed, STEP_TIMEOUT_MS);
      video.addEventListener(name, done);
      video.addEventListener('error', failed);
      signal.addEventListener('abort', failed);
      act();
      if (signal.aborted) failed();
    });
  const jump = (ms: number) => once('seeked', () => (video.currentTime = ms / 1000));
  const close = () => {
    video.removeAttribute('src');
    video.load();
  };
  const sign = createSigner();
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await once('loadeddata', () => (video.src = url));
    // What a browser recorded itself says how long it is only once its end was looked for.
    if (!Number.isFinite(video.duration)) await jump(VERY_LATE_MS);
  } catch (error) {
    close();
    throw error;
  }
  const durationMs = Math.round((Number.isFinite(video.duration) ? video.duration : video.currentTime) * 1000);
  if (video.videoWidth === 0 || durationMs <= 0) {
    close();
    throw new Error('The video has no pictures');
  }
  return {
    width: video.videoWidth,
    height: video.videoHeight,
    durationMs,
    scan: async (fromMs, toMs, { until, isEven = false, onProgress }) => {
      const begun = performance.now();
      const end = Math.min(toMs, durationMs);
      const count = Math.max(1, Math.min(MAX_SAMPLES, Math.floor((end - fromMs) / MIN_STEP_MS)));
      const everyMs = (end - fromMs) / count;
      const samples = [];
      for (const place of isEven ? coarseToFine(count) : Array.from({ length: count }, (_, i) => i)) {
        const spent = (performance.now() - begun) / (until - begun);
        if (spent > 1) break;
        onProgress?.(Math.max(spent, samples.length / count));
        const at = Math.round(fromMs + place * everyMs);
        await jump(at);
        samples.push({ at, sign: sign(video) });
      }
      samples.sort((a, b) => a.at - b.at);
      const isWhole = samples.length === count;
      return { samples, everyMs: isEven && !isWhole ? (end - fromMs) / samples.length : everyMs, untilMs: isEven || isWhole ? toMs : (samples.at(-1)?.at ?? fromMs) };
    },
    show: async (moments, onPicture) => {
      for (const [place, at] of moments.entries()) {
        await jump(at);
        onPicture(place, (context, x, y, width, height) => context.drawImage(video, x, y, width, height));
      }
    },
    nearest: atMs => Math.min(atMs, durationMs),
    close,
  };
};
