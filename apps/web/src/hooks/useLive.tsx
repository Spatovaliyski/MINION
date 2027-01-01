import type { BrainStatus, ErrorCode, Id, Note, TimelineItem } from '@orc/contracts';
import * as React from 'react';
import { LiveService } from 'services/Live';
import { LiveStore, notesKey, type Connection, type LiveState } from 'services/LiveStore';
import type { SignInNews } from 'utils/liveData';
import type { OverviewData, ProjectData } from 'utils/liveViews';

// Never started, so a reader outside the provider sees "connecting" and no data.
const LiveContext = React.createContext(new LiveStore(new LiveService()));

/** Keeps everything the readers below return current while it is mounted. Mount it once. */
export function LiveProvider({ children }: LiveProvider.Props) {
  const [store] = React.useState(() => new LiveStore(new LiveService()));

  React.useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);

  return <LiveContext.Provider value={store}>{children}</LiveContext.Provider>;
}

export namespace LiveProvider {
  export interface Props {
    children?: React.ReactNode;
  }
}

/** The selector must return a part of the state, never a new object. */
const useLive = <T,>(select: (state: LiveState) => T): T => {
  const store = React.useContext(LiveContext);
  return React.useSyncExternalStore(store.subscribe, () => select(store.getState()));
};

/** How things stand with the PC. `reconnect` tries again now. `catchUps`: see `LiveState`. */
export const useConnection: () => { connection: Connection; outdated: boolean; catchUps: number; reconnect: () => void } = () => {
  const { reconnect } = React.useContext(LiveContext);
  const connection = useLive(state => state.connection);
  const outdated = useLive(state => state.outdated);
  const catchUps = useLive(state => state.catchUps);
  return { connection, outdated, catchUps, reconnect };
};

/** All projects and accounts and what is open in them. Null until the first load; kept while offline. */
export const useOverview = (): OverviewData | null => useLive(state => state.overview?.value ?? null);

/** How the latest sign-in of an account went, as far as this page has heard. */
export const useSignInNews = (accountId: Id): SignInNews | null => useLive(state => state.signIns[accountId] ?? null);

/** Changes whenever something else may wait to be pushed in the project. See `usePush`. */
export const usePushNews = (projectId: Id): number => useLive(state => state.pushNews[projectId] ?? 0);

/** Changes whenever something about the linked computers may have. See `useLinkState`. */
export const useLinkNews = (): number => useLive(state => state.linkNews);

/** One project in full. Loaded while a component that asks for it is mounted. */
export const useProject: (projectId: Id) => { project: ProjectData | null; error: ErrorCode | null } = projectId => {
  const store = React.useContext(LiveContext);
  React.useEffect(() => store.openProject(projectId), [store, projectId]);

  const project = useLive(state => state.projects[projectId]?.value ?? null);
  const error = useLive(state => state.errors[projectId] ?? null);
  return { project, error };
};

/** Several projects in full, in the order asked for, without those that haven't loaded. */
export const useProjects: (projectIds: readonly Id[]) => ProjectData[] = projectIds => {
  const store = React.useContext(LiveContext);
  // A string, so that a new array of the same projects doesn't load them again.
  const key = projectIds.join(' ');
  React.useEffect(() => {
    const closers = key === '' ? [] : key.split(' ').map(id => store.openProject(id));
    return () => closers.forEach(close => close());
  }, [store, key]);

  const projects = useLive(state => state.projects);
  return projectIds.flatMap(id => projects[id]?.value ?? []);
};

const NO_ITEMS: readonly TimelineItem[] = [];

/** The transcript of a session, newest page first. Null while there is no session. */
export const useTimeline: (sessionId: Id | null) => {
  items: readonly TimelineItem[];
  loading: boolean;
  error: ErrorCode | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Loads the page before the first item. Calls while one is loading do nothing. */
  loadOlder: () => void;
} = sessionId => {
  const store = React.useContext(LiveContext);
  const id = sessionId ?? '';
  React.useEffect(() => (sessionId === null ? undefined : store.openTimeline(sessionId)), [store, sessionId]);

  const timeline = useLive(state => state.timelines[id]?.value ?? null);
  const error = useLive(state => state.errors[id] ?? null);
  const loadingOlder = useLive(state => state.loadingOlder[id] ?? false);
  const loadOlder = React.useCallback(() => void store.loadOlder(id), [store, id]);

  return {
    items: timeline?.items ?? NO_ITEMS,
    loading: sessionId !== null && timeline === null && error === null,
    error,
    hasOlder: timeline !== null && timeline.nextBefore !== null,
    loadingOlder,
    loadOlder,
  };
};

/**
 * What the team remembers: the notes of a project together with those for all projects, or
 * with null only the latter. Pinned first. Null until the first load, then kept up to date.
 */
export const useNotes: (projectId: Id | null) => { notes: readonly Note[] | null; error: ErrorCode | null } = projectId => {
  const store = React.useContext(LiveContext);
  React.useEffect(() => store.openNotes(projectId), [store, projectId]);

  const id = projectId ?? '';
  const notes = useLive(state => state.notes[id]?.value ?? null);
  const error = useLive(state => state.errors[notesKey(id)] ?? null);
  return { notes, error };
};

/** What the owner wants from every role in the project. Null until it is loaded; '' means no rules. */
export const useRules: (projectId: Id) => { rules: string | null; error: ErrorCode | null } = projectId => {
  const { project, error } = useProject(projectId);
  return { rules: project?.rules ?? null, error };
};

/** How the project's index stands. Null until the project is loaded. */
export const useBrainStatus: (projectId: Id) => { status: BrainStatus | null; error: ErrorCode | null } = projectId => {
  const { project, error } = useProject(projectId);
  return { status: project?.brain ?? null, error };
};
