import { OrcError, SOCKET_CLOSE_UNAUTHORIZED, SOCKET_SILENCE_MS, type ErrorCode, type Id, type ServerFrame, type StoredEvent } from '@orc/contracts';
import { applyEvent, follows, NO_DATA, type LiveData } from 'utils/liveData';
import { nextFrame } from 'utils/nextFrame';
import { mergeNewestPage, prependPage } from 'utils/timeline';
import type { LiveService } from './Live';

const RETRY_FIRST_MS = 1000;
/** Short enough that the app is back soon after the PC wakes up. */
const RETRY_MAX_MS = 15_000;
/** A PC that is off often doesn't refuse a connection, it just never answers. */
const HELLO_TIMEOUT_MS = 10_000;
/** Moving between pages of one project must not load the same data again. */
const RELEASE_MS = 30_000;
/** A phone's connection may have died unnoticed while the app was in the background. */
const SUSPECT_HIDDEN_MS = 30_000;

/** `connecting` also covers reconnecting. `unauthorized`: this device has to be paired. */
export type Connection = 'connecting' | 'online' | 'offline' | 'unauthorized';

export interface LiveState extends LiveData {
  connection: Connection;
  /** The daemon was updated since this page was loaded, so the page may misread its data. */
  outdated: boolean;
  /** How often the stream has caught up. What isn't sent as events has to be read again after each time. */
  catchUps: number;
  /** Why something that was opened has no data yet, or older rows didn't load. Notes: see `notesKey`. */
  errors: Readonly<Record<Id, ErrorCode>>;
  /** Sessions whose previous page is on its way. */
  loadingOlder: Readonly<Record<Id, true>>;
}

type Kind = 'projects' | 'timelines' | 'notes';
interface Opened {
  kind: Kind;
  id: Id;
  readers: number;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

/** Notes are opened by project id, so their errors need keys of their own. */
export const notesKey = (projectId: Id): string => `notes:${projectId}`;
const errorKey = ({ kind, id }: Pick<Opened, 'kind' | 'id'>): string => (kind === 'notes' ? notesKey(id) : id);

const codeOf = (error: unknown): ErrorCode => (error instanceof OrcError ? error.code : 'internal');
const without = <T>(record: Readonly<Record<Id, T>>, id: Id): Record<Id, T> => {
  const { [id]: _, ...rest } = record;
  return rest;
};

/** The wait before attempt `failures`: none for the first, then doubling, spread so devices don't return in step. */
export const retryDelay = (failures: number, random: number): number =>
  failures === 0 ? 0 : Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (failures - 1)) * (0.5 + random / 2);

/**
 * Keeps snapshots current through the event stream. Loads the overview, then follows events
 * from there; projects and transcripts are loaded while someone has them open.
 *
 * Events are collected and applied once per frame, so a burst of streamed text costs one
 * render. Failures end up in the state; nothing here talks to the user.
 */
export class LiveStore {
  private readonly source: LiveService.Source;
  private readonly listeners = new Set<() => void>();
  private readonly opened = new Map<string, Opened>();
  private state: LiveState = { ...NO_DATA, connection: 'connecting', outdated: false, catchUps: 0, errors: {}, loadingOlder: {} };

  private running = false;
  /** Every connect and stop starts a new attempt; answers for an older one are ignored. */
  private attempt = 0;
  private failures = 0;
  private stream: LiveService.Stream | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private helloTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private hiddenSince: number | null = null;

  /** Set until the overview is loaded and after a resync: everything has to be read again. */
  private stale = true;
  /** Counts full reloads, so a page requested before one isn't applied after it. */
  private generation = 0;
  private epoch = '';
  private version: string | null = null;
  /** The last event received. Ahead of the state by what waits in `queue`. */
  private cursor = 0;
  private queue: StoredEvent[] = [];
  private cancelFrame: (() => void) | null = null;
  /** Events received while a read is under way. Its answer may not contain them yet. */
  private recent: StoredEvent[] = [];
  private reading = 0;
  private readonly loading = new Set<string>();

  constructor(source: LiveService.Source) {
    this.source = source;
  }

  getState = (): LiveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener('online', this.reconnect);
    document.addEventListener('visibilitychange', this.onVisibility);
    void this.connect();
  }

  stop() {
    this.running = false;
    this.attempt++;
    this.disconnect();
    this.cancelFrame?.();
    this.cancelFrame = null;
    window.removeEventListener('online', this.reconnect);
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const entry of this.opened.values()) clearTimeout(entry.releaseTimer);
  }

  /** Tries again now. Also for a caller that found the daemon unreachable while the stream looks fine. */
  reconnect = () => {
    if (!this.running || this.state.connection === 'unauthorized') return;
    this.failures = 0;
    void this.connect();
  };

  /** Loads the project's snapshot and keeps it current until the returned release is called. */
  openProject(id: Id): () => void {
    return this.open('projects', id);
  }

  /** The same for the transcript of a session. */
  openTimeline(sessionId: Id): () => void {
    return this.open('timelines', sessionId);
  }

  /** The same for the notes of a project and those for all projects; with null only the latter. */
  openNotes(projectId: Id | null): () => void {
    return this.open('notes', projectId ?? '');
  }

  /** Loads the page before the oldest loaded row. Does nothing at the start or while one is loading. */
  async loadOlder(sessionId: Id) {
    const before = this.state.timelines[sessionId]?.value.nextBefore;
    if (!before || this.state.loadingOlder[sessionId]) return;
    this.set({ loadingOlder: { ...this.state.loadingOlder, [sessionId]: true }, errors: without(this.state.errors, sessionId) });
    try {
      await this.read(
        () => this.source.timeline(sessionId, before),
        page => {
          const slice = this.state.timelines[sessionId];
          if (!slice || slice.value.nextBefore !== before) return;
          // Older rows are finished, so events since the page was read hardly ever concern
          // them. A block that was still streaming is replaced as a whole when it ends.
          this.set({ timelines: { ...this.state.timelines, [sessionId]: { ...slice, value: prependPage(slice.value, page) } } });
        },
      );
    } catch (error) {
      this.set({ errors: { ...this.state.errors, [sessionId]: codeOf(error) } });
    }
    this.set({ loadingOlder: without(this.state.loadingOlder, sessionId) });
  }

  private set(change: Partial<LiveState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }

  // Connection --------------------------------------------------------------

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      this.hiddenSince = Date.now();
      return;
    }
    const wasLong = this.hiddenSince !== null && Date.now() - this.hiddenSince > SUSPECT_HIDDEN_MS;
    this.hiddenSince = null;
    if (wasLong || this.state.connection !== 'online') this.reconnect();
  };

  private disconnect() {
    this.stream?.close();
    this.stream = null;
    clearTimeout(this.retryTimer);
    clearTimeout(this.helloTimer);
    clearTimeout(this.silenceTimer);
  }

  private async connect() {
    const attempt = ++this.attempt;
    this.disconnect();
    try {
      if (this.stale) await this.loadAll(attempt);
      // A refused socket doesn't say why. Asking who we are tells "revoked" from "offline".
      else if (this.failures > 0) await this.source.me();
    } catch (error) {
      if (attempt !== this.attempt) return;
      if (codeOf(error) === 'unauthorized') return this.unauthorized();
      this.set({ connection: 'offline' });
      return this.retry();
    }
    if (attempt !== this.attempt) return;

    this.stream = this.source.connect(
      { after: this.cursor, epoch: this.epoch },
      {
        onFrame: this.onFrame,
        onClose: code => (code === SOCKET_CLOSE_UNAUTHORIZED ? this.unauthorized() : this.retry()),
      },
    );
    this.helloTimer = setTimeout(() => this.retry(), HELLO_TIMEOUT_MS);
  }

  private retry() {
    this.attempt++;
    this.disconnect();
    // `offline` stays until events flow again, so the message doesn't flicker with each try.
    if (this.state.connection === 'online') this.set({ connection: 'connecting' });
    this.retryTimer = setTimeout(() => void this.connect(), retryDelay(this.failures, Math.random()));
    this.failures++;
  }

  private unauthorized() {
    this.attempt++;
    this.disconnect();
    this.set({ connection: 'unauthorized' });
  }

  private onFrame = (frame: ServerFrame) => {
    // The daemon pings, so a long silence means the connection died without telling anyone.
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.retry(), SOCKET_SILENCE_MS);
    switch (frame.t) {
      case 'hello':
        clearTimeout(this.helloTimer);
        this.version ??= frame.version;
        if (frame.version !== this.version) this.set({ outdated: true });
        return;
      case 'event':
        return this.onEvent(frame.event);
      case 'caught_up':
        this.failures = 0;
        this.flush();
        this.set({ connection: 'online', catchUps: this.state.catchUps + 1 });
        return this.loadMissing({ again: true });
      case 'resync':
        this.stale = true;
        return this.retry();
    }
  };

  // Events ------------------------------------------------------------------

  private onEvent(event: StoredEvent) {
    const next = follows(this.cursor, event.seq);
    if (next === 'duplicate') return;
    // Reconnecting asks for everything after the cursor again, so the gap fills itself.
    if (next === 'gap') return this.retry();

    this.cursor = event.seq;
    this.queue.push(event);
    if (this.reading > 0) this.recent.push(event);
    this.cancelFrame ??= nextFrame(() => this.flush());
  }

  private flush() {
    this.cancelFrame?.();
    this.cancelFrame = null;
    if (this.queue.length === 0) return;
    const events = this.queue;
    this.queue = [];
    this.set(events.reduce<LiveData>(applyEvent, this.data()));
    for (const [id, slice] of Object.entries(this.state.timelines)) if (slice.value.incomplete) void this.load({ kind: 'timelines', id });
  }

  private data(): LiveData {
    const { overview, projects, timelines, notes, signIns, pushNews, linkNews } = this.state;
    return { overview, projects, timelines, notes, signIns, pushNews, linkNews };
  }

  // Reads -------------------------------------------------------------------

  /**
   * Reads something while events keep arriving. `apply` runs with the queue applied, and then
   * gets the events that its answer didn't contain yet.
   */
  private async read<T>(get: () => Promise<T>, apply: (answer: T) => void) {
    const { generation } = this;
    this.reading++;
    try {
      const answer = await get();
      if (generation !== this.generation) return;
      this.flush();
      apply(answer);
      this.set(this.recent.reduce<LiveData>(applyEvent, this.data()));
    } finally {
      if (--this.reading === 0) this.recent = [];
    }
  }

  /**
   * Replaces everything. The reads happen at different moments, so the stream has to start at
   * the oldest of them; each slice skips what it already contains.
   */
  private async loadAll(attempt: number) {
    // Notes carry no position of their own, so they are read afterwards, from a known one.
    const entries = [...this.opened.values()].filter(entry => entry.kind !== 'notes');
    const [overview, ...answers] = await Promise.all([
      this.source.overview(),
      ...entries.map(entry => this.fetch(entry).then(apply => ({ entry, apply, code: null })).catch((error: unknown) => ({ entry, apply: null, code: codeOf(error) }))),
    ]);
    if (attempt !== this.attempt) return;

    this.generation++;
    this.queue = [];
    this.recent = [];
    this.stale = false;
    const { seq, epoch, ...value } = overview;
    this.epoch = epoch;

    let next: LiveState = { ...this.state, ...NO_DATA, signIns: this.state.signIns, pushNews: this.state.pushNews, linkNews: this.state.linkNews, overview: { seq, value }, errors: {}, loadingOlder: {} };
    for (const { entry, apply, code } of answers) {
      if (apply) next = { ...next, ...apply({ ...next, timelines: {} }, next) };
      else next = { ...next, errors: { ...next.errors, [errorKey(entry)]: code } };
    }
    const seqs = [next.overview, ...Object.values(next.projects), ...Object.values(next.timelines)].map(slice => slice?.seq ?? seq);
    this.cursor = Math.min(...seqs);
    this.set(next);
    this.loadMissing({ again: false });
  }

  /** Reads one project or transcript. The result adds it to a state. */
  private async fetch({ kind, id }: Pick<Opened, 'kind' | 'id'>): Promise<(old: LiveData, into: LiveData) => Partial<LiveData>> {
    if (kind === 'notes') {
      // Events from here on are applied again on top of the answer, which does no harm.
      const seq = this.cursor;
      const value = await this.source.notes(id || null);
      return (_old, into) => ({ notes: { ...into.notes, [id]: { seq, value } } });
    }
    if (kind === 'projects') {
      const { seq, epoch: _, ...snapshot } = await this.source.project(id);
      return (_old, into) => ({ projects: { ...into.projects, [id]: { seq, value: { ...snapshot, delivered: [] } } } });
    }
    const page = await this.source.timeline(id);
    return (old, into) => ({
      timelines: { ...into.timelines, [id]: { seq: page.seq, value: mergeNewestPage(id, old.timelines[id]?.value ?? null, page) } },
    });
  }

  private async load(entry: Pick<Opened, 'kind' | 'id'>) {
    const key = `${entry.kind}:${entry.id}`;
    if (this.loading.has(key)) return;
    this.loading.add(key);
    const failedAs = errorKey(entry);
    if (this.state.errors[failedAs]) this.set({ errors: without(this.state.errors, failedAs) });
    try {
      await this.read(
        () => this.fetch(entry),
        apply => {
          if (this.opened.has(key)) this.set(apply(this.state, this.state));
        },
      );
    } catch (error) {
      this.set({ errors: { ...this.state.errors, [failedAs]: codeOf(error) } });
    } finally {
      this.loading.delete(key);
    }
  }

  /** `again`: also what failed before, except what doesn't exist. */
  private loadMissing({ again }: { again: boolean }) {
    for (const entry of this.opened.values()) {
      const error = this.state.errors[errorKey(entry)];
      if (!this.state[entry.kind][entry.id] && (!error || (again && error !== 'not_found'))) void this.load(entry);
    }
  }

  private open(kind: Kind, id: Id): () => void {
    const key = `${kind}:${id}`;
    const entry = this.opened.get(key) ?? { kind, id, readers: 0 };
    const isNew = !this.opened.has(key);
    this.opened.set(key, entry);
    entry.readers++;
    clearTimeout(entry.releaseTimer);
    // Without an overview there is no stream position yet; the full load includes this one.
    if (isNew && !this.stale) void this.load(entry);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--entry.readers > 0) return;
      entry.releaseTimer = setTimeout(() => {
        this.opened.delete(key);
        this.set({ [kind]: without(this.state[kind] as Record<Id, never>, id), errors: without(this.state.errors, errorKey(entry)) });
      }, RELEASE_MS);
    };
  }
}
