import { existsSync } from 'node:fs';
import path from 'node:path';
import { chooseMoments, MOMENTS_PER_SHEET, OrcError, SIGN_SIDE, signOf, splitMoments, type Ms, type Platform, type VideoLook, type VideoType } from '@orc/contracts';
import type { Watching } from '../watching.ts';

/** With the wait for its turn, a tool has to answer within 45 seconds. */
const TIMEOUT_MS: Ms = 32_000;
/** What is left of that for making the sheets. */
const SCAN_MS: Ms = 20_000;
/** Something that shows for a tenth of a second is in at least one picture. */
const PER_SECOND = 20;
const FRAME_BYTES = SIGN_SIDE ** 2 * 4;
const COLUMNS = 3;
const CELL_SIDE = 640;
const FULL_SIDE = 1920;
const MAX_JPEG_BYTES = 5 * 1024 * 1024;

/** The one that reads this type and nothing else. Left to guess, ffmpeg would also follow a playlist to other files and hosts. */
const READER: Record<VideoType, string> = { 'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska', 'video/x-matroska': 'matroska' };

/** In the folders of PATH alone, never in the folder that something runs in. */
export const findFfmpeg = (env: Record<string, string>, exists = existsSync): string | null => {
  const folders = (Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '').split(path.delimiter).filter(folder => path.isAbsolute(folder));
  return folders.flatMap(folder => ['ffmpeg.exe', 'ffmpeg'].map(name => path.join(folder, name))).find(file => exists(file)) ?? null;
};

/** For a daemon without the desktop app, on a computer that has ffmpeg. The times can't stand on its sheets: that would need a font. */
export const watchWithFfmpeg = (platform: Pick<Platform, 'spawn' | 'minimalEnv'>, exe: string, cwd: string, { timeoutMs = TIMEOUT_MS, scanMs = SCAN_MS } = {}): Watching => {
  /** Resolves false when it was stopped before its end. `onData` can stop it by answering false. */
  const run = async (args: string[], ms: Ms, onData: (chunk: Uint8Array) => boolean): Promise<boolean> => {
    const child = platform.spawn(exe, ['-hide_banner', '-nostdin', '-v', 'error', ...args, 'pipe:1'], { cwd, env: platform.minimalEnv(), owner: { kind: 'setup' } });
    let isStopped = false;
    const stop = () => {
      isStopped = true;
      void child.kill();
    };
    const late = setTimeout(stop, Math.max(0, ms));
    let errors = '';
    child.onStderr(chunk => (errors = (errors + Buffer.from(chunk).toString()).slice(-500)));
    child.onStdout(chunk => {
      if (!isStopped && !onData(chunk)) stop();
    });
    child.stdin.end();
    const { code, error } = await child.exit;
    clearTimeout(late);
    if (!isStopped && code !== 0) throw new OrcError('unavailable', `ffmpeg could not read it: ${error ?? errors}`);
    return !isStopped;
  };
  const input = ({ file, type }: VideoLook, fromMs: number, toMs: number | null): string[] => [
    '-protocol_whitelist', 'file', '-f', READER[type], '-ss', (fromMs / 1000).toFixed(3),
    ...(toMs === null ? [] : ['-t', ((toMs - fromMs) / 1000).toFixed(3)]),
    '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
  ];
  const jpeg = async (args: string[], ms: Ms): Promise<string> => {
    const parts: Uint8Array[] = [];
    let bytes = 0;
    const isWhole = await run([...args, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2pipe'], ms, chunk => {
      parts.push(chunk);
      return (bytes += chunk.length) <= MAX_JPEG_BYTES;
    });
    if (!isWhole || bytes === 0) throw new OrcError('unavailable', 'ffmpeg made no picture of it');
    return Buffer.concat(parts).toString('base64');
  };

  return {
    watch: async wanted => {
      const { fromMs, toMs, moments } = wanted;
      const end = performance.now() + timeoutMs;
      const left = () => end - performance.now();
      const everyMs = 1000 / PER_SECOND;
      if (toMs === null) {
        const picture = await jpeg([...input(wanted, fromMs, null), '-vf', `scale='min(${FULL_SIDE},iw)':'min(${FULL_SIDE},ih)':force_original_aspect_ratio=decrease`], left());
        return { sheets: [{ picture, moments: [fromMs] }], isLabelled: false, everyMs: 0, untilMs: fromMs };
      }

      const samples: { at: number; sign: Uint8Array }[] = [];
      let rest = Buffer.alloc(0);
      await run([...input(wanted, fromMs, toMs), '-vf', `fps=${PER_SECOND},scale=${SIGN_SIDE}:${SIGN_SIDE}:flags=area,format=rgba`, '-f', 'rawvideo'], Math.min(scanMs, left()), chunk => {
        rest = Buffer.concat([rest, chunk]);
        let at = 0;
        for (; at + FRAME_BYTES <= rest.length; at += FRAME_BYTES) samples.push({ at: samples.length, sign: signOf(rest.subarray(at, at + FRAME_BYTES)) });
        rest = rest.subarray(at);
        return true;
      });
      if (samples.length === 0) throw new OrcError('unavailable', 'ffmpeg found no picture in this stretch');

      const sheets = [];
      for (const places of splitMoments(chooseMoments(samples, moments))) {
        const first = places[0]!;
        const startMs = fromMs + first * everyMs;
        const rows = Math.ceil(places.length / COLUMNS);
        const filter = [
          `fps=${PER_SECOND}`,
          `select='${places.map(place => `eq(n,${place - first})`).join('+')}'`,
          `scale=${CELL_SIDE}:${CELL_SIDE}:force_original_aspect_ratio=decrease`,
          `tile=${Math.min(COLUMNS, places.length)}x${rows}`,
        ].join(',');
        const picture = await jpeg([...input(wanted, startMs, startMs + (places.at(-1)! - first + 2) * everyMs), '-vf', filter], left());
        sheets.push({ picture, moments: places.slice(0, MOMENTS_PER_SHEET).map(place => Math.round(fromMs + place * everyMs)) });
      }
      return { sheets, isLabelled: false, everyMs, untilMs: Math.round(Math.min(toMs, fromMs + samples.length * everyMs)) };
    },
  };
};
