/**
 * The files of the pictures that the owner attached, and copies of those that agents looked at, for the
 * owner to see. They lie in the data folder, which agents can't read: they get the attached ones with
 * their turn. The database says which of them exist, and a page can only ask for one by its id.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkPicture,
  MAX_PICTURE_BYTES,
  MAX_PICTURE_FAILURES,
  MAX_PICTURE_SIDE,
  MAX_SEEN_PICTURES_BYTES,
  OrcError,
  SEEN_PICTURES_KEEP_MS,
  type ErrorKind,
  type Id,
  type Ms,
  type PictureRecord,
  type PictureRefusal,
  type PictureType,
  type PictureView,
  type SeenPicture,
  type SessionRecord,
  type TurnImage,
  type TurnOutcome,
  type Writer,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { post } from '../tasks/post.ts';
import { readSeenFile, type SeenPlaces } from './seenFile.ts';

/** What a provider's refusal of a picture names. A lost connection or an unknown model has the same kind of error. */
const ABOUT_A_PICTURE = /image|picture/i;

const LEFT_OUT =
  'Turns with your pictures kept failing before the agent could do anything, so they are no longer passed to it. Say in words what they show, or attach them again in another format.';

const REFUSALS: Record<PictureRefusal, string> = {
  type: 'Only PNG, JPEG, WebP and GIF pictures can be attached',
  bytes: `A picture can have ${MAX_PICTURE_BYTES / 1024 / 1024} MB at most`,
  pixels: `A picture can be ${MAX_PICTURE_SIDE} pixels wide or high at most`,
};

export interface SentPictures {
  attached: readonly PictureRecord[];
  lost: readonly PictureRecord[];
}

interface TurnEnding {
  outcome: TurnOutcome;
  errorKind: ErrorKind | null;
  reason: string | null;
  hadOutput: boolean;
}

export interface Pictures {
  /** Writes the files of one message or task, before its row is stored. `invalid` when one isn't a picture that can be passed on. */
  keep(uploads: readonly string[] | undefined): PictureView[];
  /**
   * Copies a picture that an agent looked at, before the row for it is stored with `saveSeenPicture`. Null when
   * it isn't one that may be shown: the step in the transcript then stays plain text.
   */
  copySeen(picture: SeenPicture, places: SeenPlaces): PictureView | null;
  /** For the request of a turn. */
  images(pictures: readonly PictureRecord[]): TurnImage[];
  /** Null when there is no such picture. */
  file(id: Id): { type: PictureType; data: Buffer } | null;
  /** In the transaction that ends a turn: what became of the pictures that went with it, and of the left out ones that it mentioned. */
  turnEnded(w: Writer, session: SessionRecord, sent: SentPictures, end: TurnEnding, at: Ms): void;
  /** Forgets old copies of what agents looked at, and removes the files that nothing has any more. */
  sweep(): void;
}

export const createPictures = ({ store, clock, newId, dataDir, log }: Pick<Core, 'store' | 'clock' | 'newId' | 'dataDir' | 'log'>): Pictures => {
  const folder = path.join(dataDir, 'pictures');
  const fileOf = (id: Id): string => path.join(folder, id);
  const read = (id: Id): Buffer => readFileSync(fileOf(id));

  const check = (data: string): { type: PictureType; bytes: Buffer } => {
    const bytes = Buffer.from(data, 'base64');
    const found = checkPicture(bytes);
    if ('refused' in found) throw new OrcError('invalid', REFUSALS[found.refused]);
    return { type: found.type, bytes };
  };

  const write = (type: PictureType, bytes: Buffer): PictureView => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const id = newId();
    writeFileSync(fileOf(id), bytes, { mode: 0o600 });
    return { id, type, bytes: bytes.length };
  };

  return {
    keep: (uploads = []) => {
      // All of them first, so that a refused one leaves no files.
      return uploads.map(check).map(({ type, bytes }) => write(type, bytes));
    },
    copySeen: (picture, places) => {
      try {
        const bytes = 'data' in picture ? Buffer.from(picture.data, 'base64') : readSeenFile(picture.path, places, dataDir);
        const found = bytes && checkPicture(bytes);
        return found && 'type' in found ? write(found.type, bytes) : null;
      } catch (error) {
        // Such as deleted meanwhile, or a full disk. The turn goes on without it.
        log('warn', 'A picture that an agent looked at could not be copied', { error: String(error) });
        return null;
      }
    },
    images: pictures =>
      pictures.flatMap(({ id, type }) => {
        try {
          return [{ type, data: read(id).toString('base64') }];
        } catch (error) {
          // Such as removed by hand. Failing the turn would block the chat for good.
          log('warn', 'A picture could not be read, so the agent does not get it', { name: id, error: String(error) });
          return [];
        }
      }),
    file: id => {
      const picture = store.read.picture(id) ?? store.read.seenPicture(id);
      if (!picture) return null;
      try {
        return { type: picture.type, data: read(picture.id) };
      } catch {
        return null;
      }
    },
    turnEnded: (w, session, { attached, lost }, { outcome, errorKind, reason, hadOutput }, at) => {
      const ids = attached.map(({ id }) => id);
      if (outcome === 'ok' || hadOutput) return w.picturesGiven([...ids, ...lost.map(({ id }) => id)], session.id);
      // Only these can be the fault of a picture. Such as a lost sign-in or a busy provider can't.
      if (outcome !== 'error' || errorKind !== 'other' || !ABOUT_A_PICTURE.test(reason ?? '')) return;
      w.picturesFailed(ids);
      const last = attached.find(({ failures }) => failures + 1 === MAX_PICTURE_FAILURES);
      if (!last) return;
      const { projectId, taskId, id: sessionId } = session;
      post(w, newId, { key: `pictures-left-out:${last.id}`, projectId, taskId, sessionId, sender: 'system', recipient: 'owner', body: LEFT_OUT, badge: 'failed', wakes: false }, at);
    },
    sweep: () => {
      store.tx(w => w.dropSeenPictures({ before: clock() - SEEN_PICTURES_KEEP_MS, maxBytes: MAX_SEEN_PICTURES_BYTES }));
      let files: string[];
      try {
        files = readdirSync(folder);
      } catch {
        return;
      }
      const stored = new Set(store.read.pictureIds());
      for (const name of files) {
        if (stored.has(name)) continue;
        try {
          rmSync(fileOf(name));
        } catch (error) {
          log('warn', 'A picture that is no longer used could not be removed', { name, error: String(error) });
        }
      }
    },
  };
};
