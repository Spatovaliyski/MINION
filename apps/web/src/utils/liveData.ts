import type { EventMap, Id, StoredEvent } from '@orc/contracts';
import { reduceNotes, reduceOverview, reduceProject, type NotesData, type OverviewData, type ProjectData } from './liveViews';
import { reduceTimeline, type TimelineData } from './timeline';

/**
 * Something read from the daemon at one moment. `seq` is the last event it contains. Each
 * read has its own, because they are loaded at different times.
 */
export interface Slice<T> {
  seq: number;
  value: T;
}

/** The last thing heard about a sign-in. `seq` tells a new attempt's news from an earlier one's. */
export type SignInNews = Omit<EventMap['account.sign_in'], 'accountId'> & {
  seq: number;
  /** Of the last `started`, which says which attempt a result belongs to. 0 before the first. */
  startedSeq: number;
};

export interface LiveData {
  overview: Slice<OverviewData> | null;
  projects: Readonly<Record<Id, Slice<ProjectData>>>;
  timelines: Readonly<Record<Id, Slice<TimelineData>>>;
  /** By project id; '' holds the notes for all projects. */
  notes: Readonly<Record<Id, Slice<NotesData>>>;
  /** By account id. No snapshot holds them, so they are only known while the page is open. */
  signIns: Readonly<Record<Id, SignInNews>>;
  /** By project id: the last event after which something else may wait to be pushed. */
  pushNews: Readonly<Record<Id, number>>;
  /** The last event about linked computers, pairing with one or moving a project to one. What they say now is read from the daemon. */
  linkNews: number;
}

/** What a push takes along changes with these. The commits themselves are read from the daemon. */
const changesPush = (event: StoredEvent): boolean => event.type === 'push.changed' || event.type === 'merge.finished' || (event.type === 'task.state' && event.payload.task.state === 'merged');

const changesLink = (event: StoredEvent): boolean => event.type.startsWith('link.') || event.type.startsWith('machine.') || event.type === 'handover.updated';

export const NO_DATA: LiveData = { overview: null, projects: {}, timelines: {}, notes: {}, signIns: {}, pushNews: {}, linkNews: 0 };

/** Whether an event continues the stream. After a gap the client has to connect again. */
export const follows = (cursor: number, seq: number): 'next' | 'duplicate' | 'gap' =>
  seq <= cursor ? 'duplicate' : seq === cursor + 1 ? 'next' : 'gap';

const advance = <T>(slice: Slice<T>, event: StoredEvent, reduce: (value: T) => T): Slice<T> =>
  event.seq <= slice.seq ? slice : { seq: event.seq, value: reduce(slice.value) };

const advanceAll = <T>(slices: Readonly<Record<Id, Slice<T>>>, event: StoredEvent, reduce: (value: T) => T) =>
  Object.fromEntries(Object.entries(slices).map(([id, slice]) => [id, advance(slice, event, reduce)]));

/**
 * Applies one event to everything that was loaded before it. Pure, and safe to repeat: a
 * slice ignores events it already contains.
 */
export const applyEvent = (data: LiveData, event: StoredEvent): LiveData => {
  const project = event.projectId === null ? undefined : data.projects[event.projectId]?.value;
  const known = project ? [...project.queuedMessages, ...project.delivered] : [];
  const projects = advanceAll(data.projects, event, value => reduceProject(value, event));
  const notes = Object.fromEntries(
    Object.entries(data.notes).map(([id, slice]) => [id, advance(slice, event, value => reduceNotes(value, id || null, event))]),
  );
  if (event.type === 'project.removed') {
    delete projects[event.payload.projectId];
    delete notes[event.payload.projectId];
  }

  let { signIns } = data;
  if (event.type === 'account.sign_in') {
    const { accountId, ...news } = event.payload;
    const startedSeq = news.phase === 'started' ? event.seq : (signIns[accountId]?.startedSeq ?? 0);
    signIns = { ...signIns, [accountId]: { ...news, seq: event.seq, startedSeq } };
  }

  return {
    overview: data.overview && advance(data.overview, event, value => reduceOverview(value, event)),
    projects,
    timelines: advanceAll(data.timelines, event, value => reduceTimeline(value, event, known)),
    notes,
    signIns,
    pushNews: event.projectId !== null && changesPush(event) ? { ...data.pushNews, [event.projectId]: event.seq } : data.pushNews,
    linkNews: changesLink(event) ? event.seq : data.linkNews,
  };
};
