/** Runs in the hidden window that `watch.ts` opens, for one look into one video. */
import type { VideoLook, VideoSeen } from '@orc/contracts';
import { lookInto, withVideo, type ReadPart } from '@orc/video';

/** The time for looking through the stretch. What is left of the window's own limit goes into the sheets. */
const SCAN_MS = 20_000;
const FILE = '/file';

const read: ReadPart = async (offset, length) => {
  const answer = await fetch(FILE, { headers: { range: `bytes=${offset}-${offset + length - 1}` } });
  if (!answer.ok) throw new Error('The file cannot be read');
  return new Uint8Array(await answer.arrayBuffer());
};

const base64Of = async (file: Blob): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

const seeVideo = ({ type, fromMs, toMs, moments }: Omit<VideoLook, 'file'>, size: number): Promise<VideoSeen> =>
  withVideo({ type, size, read, url: FILE }, new AbortController().signal, async reader => {
    const { sheets, ...seen } = await lookInto(reader, { fromMs, toMs, moments, until: performance.now() + SCAN_MS });
    return { ...seen, isLabelled: true, sheets: await Promise.all(sheets.map(async sheet => ({ picture: await base64Of(sheet.file), moments: sheet.moments }))) };
  });

Object.assign(globalThis, { seeVideo });
