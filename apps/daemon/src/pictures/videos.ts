/**
 * The files of the videos that the owner attached. They lie in the data folder, which agents can't read: an agent names
 * a video by its id and gets pictures of it. What came with a message are its sheets, which are pictures like any other.
 */
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  MAX_TURN_SHEETS,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_MS,
  MOMENTS_PER_SHEET,
  OrcError,
  parseVideoTime,
  UNSENT_VIDEO_KEEP_MS,
  VIDEO_DISK_RESERVE_BYTES,
  VIDEO_SIGNATURE_BYTES,
  VIDEO_UPLOAD_SILENCE_MS,
  videoTime,
  videoTypeOf,
  type Caller,
  type Id,
  type Ms,
  type ToolInput,
  type VideoLook,
  type VideoRecord,
  type VideoSeen,
  type VideoType,
  type VideoUpload,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { needMainProject, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import type { Watching } from '../watching.ts';

/** A phone and the PC, each with one. */
const MAX_UPLOADS = 2;
/** Reading one keeps a few processor cores busy, so they take turns. Whoever waits longer is told. */
const WAIT_MS: Ms = 9_000;
/** More than can run at once. The oldest go. */
const MAX_TURNS = 50;
const MB = 1024 * 1024;

const tooLarge = () => new OrcError('invalid', `A video can have ${MAX_VIDEO_BYTES / MB} MB at most`);

export interface VideosOptions {
  silenceMs?: Ms;
  waitMs?: Ms;
  freeBytes?: (folder: string) => Promise<number>;
}

export interface Videos {
  handlers: Handlers;
  /** Takes the file of a video, as it comes in. Nothing of it stays when it isn't one, or doesn't come to its end. */
  receive(projectId: Id, source: Readable, declaredBytes: number | null): Promise<VideoUpload>;
  /** Whether there is anything here that can read a video. Without it, agents have only the overview. */
  canSee(): boolean;
  /** For an agent. It reaches only what its own session was given. */
  see(caller: Caller, wanted: ToolInput<'see_video'>): Promise<Record<string, unknown> & { pictures: string[] }>;
  /** Forgets what was sent and never used, and removes the files that nothing has any more. */
  sweep(): void;
}

const freeOn = async (folder: string): Promise<number> => {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
};

/** Passes on what a video file may be, and ends with an error for anything else. */
const checking = (declaredBytes: number, silenceMs: Ms, onSilence: (error: OrcError) => void): { stream: Transform; type(): VideoType } => {
  let head = Buffer.alloc(0);
  let type: VideoType | null = null;
  let bytes = 0;
  const silent = setTimeout(() => onSilence(new OrcError('expired', 'Nothing more came of the video')), silenceMs);
  const decide = (): void => {
    type = videoTypeOf(head);
    if (!type) throw new OrcError('invalid', 'Only MP4, MOV, WebM and MKV videos can be attached');
  };
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      silent.refresh();
      bytes += chunk.length;
      try {
        if (bytes > declaredBytes) throw tooLarge();
        if (type) return done(null, chunk);
        head = Buffer.concat([head, chunk]);
        if (head.length < VIDEO_SIGNATURE_BYTES) return done();
        decide();
        done(null, head);
      } catch (error) {
        done(error as Error);
      }
    },
    flush(done) {
      try {
        if (!type) throw new OrcError('invalid', 'This file is too short to be a video');
        if (bytes !== declaredBytes) throw new OrcError('invalid', 'The video did not come completely');
        done();
      } catch (error) {
        done(error as Error);
      }
    },
    destroy(error, done) {
      clearTimeout(silent);
      done(error);
    },
  });
  return { stream, type: () => type! };
};

/** What the agent asked for, in milliseconds. */
const stretchOf = ({ from, to }: Pick<ToolInput<'see_video'>, 'from' | 'to'>, durationMs: number): { fromMs: number; toMs: number | null } => {
  const read = (name: string, text: string): number => {
    const at = parseVideoTime(text);
    if (at === null) throw new OrcError('invalid', `"${name}" is a time in the video, such as 3:41.2 or 221.2 for seconds`);
    return at;
  };
  const fromMs = from === undefined ? 0 : read('from', from);
  const toMs = to === undefined ? null : read('to', to);
  // The page measured it, and the last picture can come a little before the end.
  if (fromMs > durationMs) throw new OrcError('invalid', `The video is ${videoTime(durationMs)} long`);
  if (toMs !== null && toMs <= fromMs) throw new OrcError('invalid', '"to" must be later than "from"');
  return { fromMs, toMs: toMs === null ? (from === undefined ? durationMs : null) : Math.min(toMs, durationMs) };
};

export const createVideos = (
  { store, clock, newId, dataDir, log }: Pick<Core, 'store' | 'clock' | 'newId' | 'dataDir' | 'log'>,
  /** The first that can read a file does it. */
  watchers: readonly Watching[],
  readPicture: (id: Id) => Buffer | null,
  { silenceMs = VIDEO_UPLOAD_SILENCE_MS, waitMs = WAIT_MS, freeBytes = freeOn }: VideosOptions = {},
): Videos => {
  const folder = path.join(dataDir, 'videos');
  const fileOf = (id: Id): string => path.join(folder, id);
  /** The files that are being written, which no sweep may take. */
  const coming = new Set<string>();
  let uploads = 0;
  /** Sheets by turn. In memory: a turn doesn't outlive the app either. */
  const used = new Map<Id, number>();
  let last: Promise<unknown> = Promise.resolve();

  const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    let isGivenUp = false;
    let late: NodeJS.Timeout | undefined;
    const before = last;
    const mine = (async () => {
      await before.catch(() => {});
      if (isGivenUp) throw new OrcError('busy', 'Another video is being read right now. Try again');
      clearTimeout(late);
      return work();
    })();
    last = mine;
    const givenUp = new Promise<never>((_, refuse) => {
      late = setTimeout(() => {
        isGivenUp = true;
        refuse(new OrcError('busy', 'Another video is being read right now. Try again'));
      }, waitMs);
    });
    return Promise.race([mine, givenUp]);
  };

  const spend = (turnId: Id, sheets: number): void => {
    const sum = (used.get(turnId) ?? 0) + sheets;
    if (sum > MAX_TURN_SHEETS) {
      const left = MAX_TURN_SHEETS - (used.get(turnId) ?? 0);
      throw new OrcError('rule_broken', left > 0 ? `You can look at ${left} more sheets in this turn, so ask for ${left * MOMENTS_PER_SHEET} moments at most` : 'You have looked at all the sheets that one turn may have. Go on with what you know, and say what you could not see');
    }
    used.delete(turnId);
    used.set(turnId, sum);
    if (used.size > MAX_TURNS) used.delete(used.keys().next().value as Id);
  };

  /** What the page made when the video was attached: the sheets that reach into this stretch. */
  const overviewOf = (id: Id, fromMs: number, toMs: number): VideoSeen['sheets'] => {
    const sheets = store.read.videoSheets(id).flatMap(({ id: pictureId, moments }) => {
      const picture = readPicture(pictureId);
      return picture && moments ? [{ picture: picture.toString('base64'), moments }] : [];
    });
    return sheets.filter(({ moments }, i) => moments[0]! <= toMs && (sheets[i + 1]?.moments[0] ?? Infinity) > fromMs);
  };

  const look = async (wanted: VideoLook): Promise<VideoSeen | null> => {
    for (const watcher of watchers) {
      try {
        return await watcher.watch(wanted);
      } catch (error) {
        log('warn', 'A video could not be read', { type: wanted.type, ...describeError(error) });
      }
    }
    return null;
  };

  const sweep = (): void => {
    store.tx(w => w.dropVideos(clock() - UNSENT_VIDEO_KEEP_MS));
    let files: string[];
    try {
      files = readdirSync(folder);
    } catch {
      return;
    }
    const stored = new Set(store.read.videoIds());
    for (const name of files) {
      if (stored.has(name) || coming.has(name)) continue;
      try {
        rmSync(path.join(folder, name));
      } catch (error) {
        // Such as one that is being read.
        log('warn', 'A video that is no longer used could not be removed', { name, error: String(error) });
      }
    }
  };

  const inProject = (projectId: Id, id: Id): VideoRecord | null => {
    const video = store.read.video(id);
    return video?.projectId === projectId ? video : null;
  };

  return {
    receive: async (projectId, source, declaredBytes) => {
      needMainProject(store.read, projectId);
      if (declaredBytes === null || declaredBytes < 1) throw new OrcError('invalid', 'The size of the video is missing');
      if (declaredBytes > MAX_VIDEO_BYTES) throw tooLarge();
      if (uploads >= MAX_UPLOADS) throw new OrcError('busy', 'Other videos are still on their way. Try again in a moment');
      const id = newId();
      const part = `${id}.part`;
      coming.add(part).add(id);
      uploads++;
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        if ((await freeBytes(folder)) < declaredBytes + VIDEO_DISK_RESERVE_BYTES) throw new OrcError('unavailable', 'There is not enough room left on the disk of this computer for the video');
        const checked = checking(declaredBytes, silenceMs, error => source.destroy(error));
        // Whoever sends one that is refused has to hear why, so the connection stays.
        await pipeline(source.iterator({ destroyOnReturn: false }), checked.stream, createWriteStream(path.join(folder, part), { flags: 'wx', mode: 0o600 }));
        renameSync(path.join(folder, part), fileOf(id));
        store.tx(w => w.saveVideo({ id, projectId: needMainProject(w, projectId).id, type: checked.type(), bytes: declaredBytes, createdAt: clock() }));
        return { id };
      } catch (error) {
        for (const name of [part, id]) rmSync(path.join(folder, name), { force: true });
        // Such as a page that was closed or that cancelled it.
        throw error instanceof OrcError ? error : new OrcError('expired', 'The video did not come completely');
      } finally {
        uploads--;
        coming.delete(part);
        coming.delete(id);
      }
    },
    canSee: () => watchers.length > 0,
    see: async ({ sessionId, turnId }, { video: id, moments = MOMENTS_PER_SHEET, ...times }) => {
      const given = store.read.sessionVideos(sessionId);
      const video = given.find(one => one.id === id);
      if (!video) throw new OrcError('not_found', `You have no video with this id. Yours: ${given.map(one => one.id).join(', ') || 'none'}`);
      const durationMs = video.facts?.durationMs ?? MAX_VIDEO_MS;
      const { fromMs, toMs } = stretchOf(times, durationMs);
      const isThere = existsSync(fileOf(id));
      const sheetsWanted = toMs === null ? 1 : Math.ceil(moments / MOMENTS_PER_SHEET);
      spend(turnId, sheetsWanted);

      const seen = isThere ? await inTurn(() => look({ file: fileOf(id), type: video.type, fromMs, toMs, moments })).catch(error => {
            // It saw nothing.
            spend(turnId, -sheetsWanted);
            throw error;
          }) : null;
      if (!seen || seen.sheets.length === 0) {
        const sheets = overviewOf(id, fromMs, toMs ?? fromMs).slice(0, sheetsWanted);
        return {
          video: id,
          length: videoTime(durationMs),
          note: `${isThere ? 'This computer could not read the file of the video' : 'The file of the video is gone'}, so nothing closer can be seen. These are the sheets from the message again. Say so where it matters, and which seconds you would need pictures of.`,
          sheets: sheets.map(sheet => sheet.moments.map(videoTime)),
          pictures: sheets.map(({ picture }) => picture),
        };
      }
      const found = seen.sheets.reduce((sum, sheet) => sum + sheet.moments.length, 0);
      const isCut = toMs !== null && seen.untilMs + 1000 < toMs;
      const notes = [
        !seen.isLabelled && 'The times are not on the sheets: they stand here in reading order.',
        isCut && `There was only time to look up to ${videoTime(seen.untilMs)}. Ask for the rest from there.`,
        toMs !== null && !isCut && found < moments && 'Everything else in this stretch looks like one of these.',
      ].filter(Boolean);
      return {
        video: id,
        length: videoTime(durationMs),
        ...(toMs !== null && { lookedAt: `a picture every ${(seen.everyMs / 1000).toFixed(2)} s from ${videoTime(fromMs)} to ${videoTime(isCut ? seen.untilMs : toMs)}` }),
        sheets: seen.sheets.map(sheet => sheet.moments.map(videoTime)),
        ...(notes.length > 0 && { note: notes.join(' ') }),
        pictures: seen.sheets.map(({ picture }) => picture),
      };
    },
    sweep,
    handlers: {
      discardVideo: ({ params: { id: projectId, videoId } }) => {
        needProject(store.read, projectId);
        if (inProject(projectId, videoId)) {
          store.tx(w => w.discardVideo(videoId));
          sweep();
        }
        return { ok: true };
      },
    },
  };
};
