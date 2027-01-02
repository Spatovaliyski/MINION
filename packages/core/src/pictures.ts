import { MAX_PICTURE_FAILURES, MAX_TURN_PICTURE_BYTES, MAX_TURN_PICTURES, type Id, type PictureRecord, type VideoRecord } from '@orc/contracts';

type Picture = Pick<PictureRecord, 'id' | 'bytes' | 'givenSession' | 'failures'> & Partial<Pick<PictureRecord, 'videoId' | 'moments'>>;

/** A video whose overview is among the attached pictures. */
export interface ShownVideo {
  id: Id;
  /** The place of its first sheet among the attached ones, counted from 0. */
  first: number;
  sheets: number;
  moments: number;
}

/** What the prompt says about the pictures of a task or of one message. */
export interface PictureCounts {
  /** Handed over with this turn. */
  attached: number;
  /** The conversation has them already. */
  seen: number;
  /** Left out, because turns with them kept failing, and the conversation hasn't heard of it. */
  lost: number;
  /** Of those that are attached, in their order. */
  ids: Id[];
  /** Left out when there are none. */
  videos?: ShownVideo[];
}

/** What the prompt says about a video beside that. */
export type VideoFacts = ReadonlyMap<Id, NonNullable<VideoRecord['facts']>>;

const videosIn = (attached: readonly Picture[]): ShownVideo[] => {
  const found = new Map<Id, ShownVideo>();
  attached.forEach(({ videoId, moments }, place) => {
    if (!videoId) return;
    const video = found.get(videoId) ?? { id: videoId, first: place, sheets: 0, moments: 0 };
    found.set(videoId, { ...video, sheets: video.sheets + 1, moments: video.moments + (moments?.length ?? 0) });
  });
  return [...found.values()];
};

export interface TurnPictures<M, P> {
  /** In the order in which the prompt numbers them: those of the task, then those of each message. */
  attach: P[];
  /** The left out ones that this prompt mentions. They count as given afterwards, so that it says so once. */
  lost: P[];
  task: PictureCounts;
  /** The messages that this turn reads. The others wait for the next one. */
  messages: (M & { shown: PictureCounts })[];
}

/**
 * Chooses the pictures of one turn. A picture goes to a conversation once. The messages are cut
 * off where their pictures would get too much for one request: the first one always fits, because
 * a task and a message can hold only half of it each.
 */
export const takePictures = <M, P extends Picture>(sessionId: Id, taskPictures: readonly P[], messages: readonly { message: M; pictures: readonly P[] }[]): TurnPictures<M, P> => {
  const attach: P[] = [];
  const lost: P[] = [];
  let bytes = 0;
  const split = (pictures: readonly P[]) => {
    const broken = pictures.filter(picture => picture.failures >= MAX_PICTURE_FAILURES);
    const sound = pictures.filter(picture => !broken.includes(picture));
    const seen = sound.filter(picture => picture.givenSession === sessionId);
    const fresh = sound.filter(picture => !seen.includes(picture));
    const untold = broken.filter(picture => picture.givenSession !== sessionId);
    const videos = videosIn(fresh);
    return { fresh, untold, size: fresh.reduce((sum, picture) => sum + picture.bytes, 0), counts: { attached: fresh.length, seen: seen.length, lost: untold.length, ids: fresh.map(({ id }) => id), ...(videos.length > 0 && { videos }) } };
  };
  const take = ({ fresh, untold, size, counts }: ReturnType<typeof split>): PictureCounts => {
    attach.push(...fresh);
    lost.push(...untold);
    bytes += size;
    return counts;
  };

  const task = take(split(taskPictures));
  const read: (M & { shown: PictureCounts })[] = [];
  for (const { message, pictures } of messages) {
    const found = split(pictures);
    if (read.length > 0 && (attach.length + found.fresh.length > MAX_TURN_PICTURES || bytes + found.size > MAX_TURN_PICTURE_BYTES)) break;
    read.push({ ...message, shown: take(found) });
  }
  return { attach, lost, task, messages: read };
};
