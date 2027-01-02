import * as React from 'react';
import type { ChosenPicture } from 'utils/pictures';

/** One list for every draft without pictures, so that their state doesn't change on every read. */
const NONE: readonly ChosenPicture[] = [];

/** `refused`: the agent had read the message before the change was saved. */
export type EditState = 'open' | 'refused';

/** The unsent drafts by their key. Whatever is on screen follows a change, also one made from elsewhere. */
const createDrafts = () => {
  const texts = new Map<string, string>();
  const pictures = new Map<string, readonly ChosenPicture[]>();
  const edits = new Map<string, EditState>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(listener => listener());

  const isIn = (key: string, id: string) => (pictures.get(key) ?? NONE).some(picture => picture.id === id);

  const drafts = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    text: (key: string) => texts.get(key) ?? '',
    pictures: (key: string) => pictures.get(key) ?? NONE,
    /** Whether this draft changes a message that was sent, and how that goes. */
    edit: (key: string) => edits.get(key) ?? null,
    setEdit: (key: string, next: EditState | null) => {
      if (next === null) edits.delete(key);
      else edits.set(key, next);
      changed();
    },
    setText: (key: string, next: string) => {
      if (next === '') texts.delete(key);
      else texts.set(key, next);
      changed();
    },
    /** `isSent`: what goes was sent. Otherwise nobody needs the file of a video that is now in no draft. */
    setPictures: (key: string, next: readonly ChosenPicture[], isSent = false) => {
      const before = drafts.pictures(key);
      if (next.length === 0) pictures.delete(key);
      else pictures.set(key, next);
      for (const { id, video } of isSent ? NONE : before) if (video?.discard && ![...pictures.keys()].some(other => isIn(other, id))) video.discard();
      changed();
    },
    /** Changes one wherever it is by now: while a video is prepared, its draft can move. Null takes it out. */
    updatePicture: (id: string, change: (picture: ChosenPicture) => ChosenPicture | null) => {
      for (const [key, list] of pictures) if (isIn(key, id)) drafts.setPictures(key, list.flatMap(picture => (picture.id === id ? (change(picture) ?? []) : picture)));
    },
    /** Moves what is unsent to another recipient, unless something unsent waits there already. */
    carry: (from: string, to: string) => {
      if (texts.has(to) || pictures.has(to)) return;
      const text = drafts.text(from);
      const attached = drafts.pictures(from);
      drafts.setText(to, text);
      drafts.setPictures(to, attached);
      drafts.setText(from, '');
      drafts.setPictures(from, NONE);
    },
  };
  return drafts;
};

const DraftsContext = React.createContext(createDrafts());

/**
 * Keeps unsent text and pictures while the owner looks at other pages. In memory only: what
 * someone writes to an agent doesn't belong in browser storage.
 */
export function DraftsProvider({ children }: DraftsProvider.Props) {
  const [drafts] = React.useState(createDrafts);
  return <DraftsContext.Provider value={drafts}>{children}</DraftsContext.Provider>;
}

export namespace DraftsProvider {
  export interface Props {
    children?: React.ReactNode;
  }
}

/** All drafts, for what writes one without showing it. */
export const useDraftStore = () => React.useContext(DraftsContext);

export const useCarryDraft: () => (from: string, to: string) => void = () => useDraftStore().carry;

/** The unsent text for one recipient. */
export function useDraft(key: string) {
  const drafts = useDraftStore();
  const text = React.useSyncExternalStore(drafts.subscribe, () => drafts.text(key));
  const setDraft = (next: string) => drafts.setText(key, next);

  return { text, setDraft };
}

/**
 * The unsent pictures of one draft, like `useDraft`. `latest` reads them as they are now, for
 * after a wait, in which they may have changed.
 */
export function useDraftPictures(key: string) {
  const drafts = useDraftStore();
  const pictures = React.useSyncExternalStore(drafts.subscribe, () => drafts.pictures(key));

  const latest = () => drafts.pictures(key);
  const setPictures = (next: readonly ChosenPicture[], isSent?: boolean) => drafts.setPictures(key, next, isSent);

  return { pictures, latest, setPictures, updatePicture: drafts.updatePicture };
}
