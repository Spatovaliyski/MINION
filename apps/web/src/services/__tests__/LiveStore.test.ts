import { OrcError, SOCKET_CLOSE_UNAUTHORIZED, SOCKET_PING_MS, SOCKET_SILENCE_MS, type Note, type Overview, type ServerFrame, type StoredEvent, type TimelinePage } from '@orc/contracts';
import { event, message, note, overview, snapshot, T0, task, textItem } from '../../testing/fixtures';
import type { LiveService } from '../Live';
import { LiveStore, retryDelay } from '../LiveStore';

const piece = (seq: number, text = `${seq} `) => event(seq, 'turn.text', { turnId: 'turn2', block: 'b', text, final: false });
const page = (o: Partial<TimelinePage> = {}): TimelinePage => ({ items: [textItem(5)], nextBefore: null, seq: 10, ...o });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => (resolve = done));
  return { promise, resolve };
};

/** Lets answered promises and zero timers run, but not the next frame. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const frame = () => vi.advanceTimersByTimeAsync(20);

const setup = async ({ started = true } = {}) => {
  const streams: { position: LiveService.Position; handlers: LiveService.Handlers; close: ReturnType<typeof vi.fn> }[] = [];
  const source = {
    me: vi.fn(async () => ({}) as never),
    overview: vi.fn(async (): Promise<Overview> => overview()),
    project: vi.fn(async () => snapshot()),
    timeline: vi.fn(async (_id: string, _before?: number) => page()),
    notes: vi.fn(async (_projectId: string | null) => [note()]),
    connect: vi.fn((position: LiveService.Position, handlers: LiveService.Handlers) => {
      const close = vi.fn();
      streams.push({ position, handlers, close });
      return { close };
    }),
  };
  const store = new LiveStore(source);
  const send = (...frames: ServerFrame[]) => frames.forEach(item => streams.at(-1)!.handlers.onFrame(item));
  const sendEvents = (...events: StoredEvent[]) => send(...events.map(item => ({ t: 'event' as const, event: item })));
  const greet = (version = '1') => send({ t: 'hello', epoch: 'e1', latestSeq: 10, version }, { t: 'caught_up', seq: 10 });
  const texts = () => store.getState().timelines.s1!.value.items.map(item => (item.kind === 'text' ? item.text : item.kind));

  if (started) {
    store.start();
    await settle();
    greet();
  }
  return { store, source, streams, send, sendEvents, greet, texts };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('LiveStore', () => {
  it('should load the overview and follow the stream from there', async () => {
    const { store, streams, sendEvents } = await setup();
    expect(streams[0]!.position).toEqual({ after: 10, epoch: 'e1' });
    expect(store.getState().connection).toBe('online');

    sendEvents(event(11, 'task.created', { task: task() }));
    await frame();

    expect(store.getState().overview!.value.tasks).toHaveLength(1);
  });

  it('should tell its readers once per frame', async () => {
    const { store, sendEvents, texts } = await setup();
    store.openTimeline('s1');
    await settle();
    const listener = vi.fn();
    store.subscribe(listener);

    sendEvents(piece(11), piece(12), piece(13));
    expect(listener).not.toHaveBeenCalled();
    await frame();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(texts()).toEqual(['text 5', '11 12 13 ']);
  });

  it('should ignore duplicates and reconnect from the last event after a gap', async () => {
    const { store, streams, sendEvents, greet, texts } = await setup();
    store.openTimeline('s1');
    await settle();

    sendEvents(piece(11), piece(11), piece(13));
    await settle();

    expect(streams).toHaveLength(2);
    expect(streams[0]!.close).toHaveBeenCalled();
    expect(streams[1]!.position.after).toBe(11);
    sendEvents(piece(12), piece(13));
    greet();
    await frame();
    expect(texts()).toEqual(['text 5', '11 12 13 ']);
  });

  it('should apply events to a page that was read before they happened, and only once', async () => {
    const { store, source, sendEvents, texts } = await setup();
    const answer = deferred<TimelinePage>();
    source.timeline.mockReturnValueOnce(answer.promise);
    store.openTimeline('s1');

    sendEvents(piece(11), piece(12), piece(13));
    // The daemon read the page after event 12, so it already contains 11 and 12.
    answer.resolve(page({ seq: 12, items: [textItem(11, { turnId: 'turn2', block: 'b', text: '11 12 ', final: false })] }));
    await frame();

    expect(texts()).toEqual(['11 12 13 ']);
  });

  it('should load everything again on resync', async () => {
    const { store, source, streams, send, greet } = await setup();
    store.openProject('p1');
    store.openTimeline('s1');
    await settle();
    source.overview.mockResolvedValueOnce(overview({ seq: 50, epoch: 'e2', projects: [] }));
    source.project.mockResolvedValueOnce(snapshot({ seq: 48, epoch: 'e2' }));
    source.timeline.mockResolvedValueOnce(page({ seq: 51, items: [textItem(40)] }));

    send({ t: 'resync', why: 'epoch' });
    await settle();

    // From the oldest of the three, or the project would miss 49 and 50.
    expect(streams.at(-1)!.position).toEqual({ after: 48, epoch: 'e2' });
    expect(store.getState().overview!.value.projects).toEqual([]);
    expect(store.getState().timelines.s1!.value.items.map(item => item.seq)).toEqual([40]);
    greet();
    expect(store.getState().connection).toBe('online');
  });

  it('should say offline, keep the data and come back by itself', async () => {
    const { store, source, streams, greet } = await setup();
    source.me.mockRejectedValueOnce(new OrcError('offline', ''));

    streams[0]!.handlers.onClose(1006);
    expect(store.getState().connection).toBe('connecting');
    await settle();
    expect(store.getState().connection).toBe('offline');
    expect(store.getState().overview).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1000);
    expect(streams).toHaveLength(2);
    expect(store.getState().connection).toBe('offline');
    greet();
    expect(store.getState().connection).toBe('online');
  });

  it('should keep trying when the first load fails', async () => {
    const { store, source } = await setup({ started: false });
    source.overview.mockRejectedValue(new OrcError('offline', ''));
    store.start();
    await settle();
    expect(store.getState().connection).toBe('offline');

    source.overview.mockResolvedValue(overview());
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getState().overview).not.toBeNull();
  });

  it.each([
    ['the socket says so', async (s: Awaited<ReturnType<typeof setup>>) => s.streams[0]!.handlers.onClose(SOCKET_CLOSE_UNAUTHORIZED)],
    [
      'it was revoked while away',
      async (s: Awaited<ReturnType<typeof setup>>) => {
        s.source.me.mockRejectedValue(new OrcError('unauthorized', ''));
        s.streams[0]!.handlers.onClose(1006);
      },
    ],
  ])('should stop when the device is not paired any more: %s', async (_, lose) => {
    const fixture = await setup();

    await lose(fixture);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(fixture.store.getState().connection).toBe('unauthorized');
    expect(fixture.streams).toHaveLength(1);
  });

  it('should give up on a connection that never answers', async () => {
    const { store, streams } = await setup({ started: false });
    store.start();
    await settle();

    await vi.advanceTimersByTimeAsync(11_000);

    expect(streams.length).toBeGreaterThan(1);
  });

  it('should notice that the daemon was updated', async () => {
    const { store, streams, greet } = await setup();
    streams[0]!.handlers.onClose(1006);
    await settle();

    greet('2');

    expect(store.getState().outdated).toBe(true);
  });

  it('should load older pages one at a time until the start', async () => {
    const { store, source, texts } = await setup();
    source.timeline.mockResolvedValueOnce(page({ nextBefore: 5 }));
    store.openTimeline('s1');
    await settle();
    source.timeline.mockResolvedValueOnce(page({ items: [textItem(2)] }));

    void store.loadOlder('s1');
    void store.loadOlder('s1');
    await settle();
    await store.loadOlder('s1');

    expect(source.timeline.mock.calls).toEqual([['s1'], ['s1', 5]]);
    expect(texts()).toEqual(['text 2', 'text 5']);
    expect(store.getState().loadingOlder).toEqual({});
  });

  it('should read the page again when a delivered message is unknown', async () => {
    const { store, source, sendEvents } = await setup();
    store.openTimeline('s1');
    await settle();
    const item = { kind: 'message' as const, seq: 6, at: 1, message: message({ id: 'mx', deliveredTurn: 'turn2' }) };
    source.timeline.mockResolvedValueOnce(page({ seq: 11, items: [textItem(5), item] }));

    sendEvents(event(11, 'turn.started', { turnId: 'turn2', sessionId: 's1', taskId: null, accountId: 'a1', messageIds: ['mx'] }));
    await frame();

    expect(source.timeline).toHaveBeenCalledTimes(2);
    expect(store.getState().timelines.s1!.value).toMatchObject({ incomplete: false, items: [{ seq: 5 }, { seq: 6 }] });
  });

  it('should remember why a project did not load and try again with the next connection', async () => {
    const { store, source, streams, greet } = await setup();
    source.project.mockRejectedValueOnce(new OrcError('offline', ''));
    store.openProject('p1');
    await settle();
    expect(store.getState().errors.p1).toBe('offline');

    streams[0]!.handlers.onClose(1006);
    await settle();
    greet();
    await settle();

    expect(store.getState().errors.p1).toBeUndefined();
    expect(store.getState().projects.p1).toBeTruthy();
  });

  it('should keep data for a moment after its last reader left', async () => {
    const { store, source } = await setup();
    const release = store.openTimeline('s1');
    await settle();

    release();
    store.openTimeline('s1')();
    expect(source.timeline).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(31_000);

    expect(store.getState().timelines.s1).toBeUndefined();
  });
});

describe('notes', () => {
  it('should load them and keep them current through the stream', async () => {
    const { store, source, sendEvents } = await setup();
    store.openNotes('p1');
    store.openNotes(null);
    await settle();
    expect(source.notes.mock.calls).toEqual([['p1'], [null]]);

    sendEvents(
      event(11, 'note.saved', { note: note({ id: 'n2', text: 'Only here', pinned: true }) }),
      event(12, 'note.saved', { note: note({ id: 'n3', projectId: null, createdAt: T0 + 5 }) }),
      event(13, 'note.saved', { note: note({ id: 'n4', projectId: 'other' }) }),
    );
    await frame();

    const ids = (key: string) => store.getState().notes[key]!.value.map(row => row.id);
    expect(ids('p1')).toEqual(['n2', 'n3', 'n1']);
    expect(ids('')).toEqual(['n3', 'n1']);

    sendEvents(event(14, 'note.deleted', { noteId: 'n1' }));
    await frame();
    expect(ids('p1')).toEqual(['n2', 'n3']);
  });

  it('should not lose what happens while they are read', async () => {
    const { store, source, sendEvents } = await setup();
    const answer = deferred<Note[]>();
    source.notes.mockReturnValueOnce(answer.promise);
    store.openNotes('p1');

    sendEvents(event(11, 'note.saved', { note: note({ id: 'n2' }) }));
    answer.resolve([note()]);
    await frame();

    expect(store.getState().notes.p1!.value.map(row => row.id).sort()).toEqual(['n1', 'n2']);
  });

  it('should read them again after a resync, and keep their errors apart from the project', async () => {
    const { store, source, send, greet } = await setup();
    source.notes.mockRejectedValueOnce(new OrcError('offline', ''));
    store.openProject('p1');
    store.openNotes('p1');
    await settle();
    expect(store.getState().errors).toEqual({ 'notes:p1': 'offline' });

    send({ t: 'resync', why: 'epoch' });
    await settle();
    greet();
    await settle();

    expect(store.getState().notes.p1!.value).toHaveLength(1);
    expect(store.getState().errors).toEqual({});
  });
});

describe('heartbeat', () => {
  it('should connect again after a long silence', async () => {
    const { store, streams } = await setup();

    await vi.advanceTimersByTimeAsync(SOCKET_SILENCE_MS - 1);
    expect(streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);

    expect(streams[0]!.close).toHaveBeenCalled();
    expect(streams).toHaveLength(2);
    expect(store.getState().connection).toBe('connecting');
  });

  it('should stay while pings arrive', async () => {
    const { streams, send } = await setup();

    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(SOCKET_PING_MS);
      send({ t: 'ping' });
    }

    expect(streams).toHaveLength(1);
  });
});

describe('retryDelay', () => {
  it('should try at once, then wait longer up to a limit', () => {
    expect([0, 1, 2, 3, 10].map(failures => retryDelay(failures, 1))).toEqual([0, 1000, 2000, 4000, 15_000]);
    expect(retryDelay(1, 0)).toBe(500);
  });
});
