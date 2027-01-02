import { MAX_VIDEO_MS, MOMENTS_PER_SHEET, overviewSheets, VIDEO_SIGNATURE_BYTES, videoTypeOf } from '@orc/contracts';
import { lookInto, withVideo, type ReadPart } from '@orc/video';

/** Enough for all of some minutes. Of a longer one it looks at parts everywhere, and an agent can look closer at the file later. */
const SCAN_MS = 12_000;

export interface VideoOverview {
  durationMs: number;
  width: number;
  height: number;
  /** How far apart the pictures were that the moments were chosen from. */
  everyMs: number;
  sheets: { file: Blob; moments: number[] }[];
}

/**
 * Looks through a video and puts the moments where its picture changes on a few sheets, each with its time: what an agent
 * gets to see first. More for a longer one, and few for one that stands still. `video`: this browser can't read it.
 */
export const videoOverview = async (file: Blob, { signal, onProgress }: { signal: AbortSignal; onProgress?: (part: number) => void }): Promise<VideoOverview | 'video' | 'video_long'> => {
  const url = URL.createObjectURL(file);
  const read: ReadPart = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  try {
    const type = videoTypeOf(await read(0, VIDEO_SIGNATURE_BYTES));
    if (!type) return 'video';
    return await withVideo({ type, size: file.size, read, url }, signal, async reader => {
      const { durationMs, width, height } = reader;
      if (durationMs > MAX_VIDEO_MS) return 'video_long';
      const count = overviewSheets(durationMs) * MOMENTS_PER_SHEET;
      const { sheets, everyMs } = await lookInto(reader, { fromMs: 0, toMs: durationMs, moments: count, until: performance.now() + SCAN_MS, isEven: true, onProgress });
      return { durationMs, width, height, everyMs, sheets };
    });
  } catch {
    return 'video';
  } finally {
    URL.revokeObjectURL(url);
  }
};
