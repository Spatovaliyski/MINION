// Stands in for the daemon in tests: answers `fetch` from a table and hands the test the
// event socket. Nothing the app ships imports this.
import { ERROR_STATUS, type ServerFrame, type StoredEvent, type WireErrorCode } from '@orc/contracts';
import { overview, setup, snapshot, system } from './fixtures';

type Answer = unknown | ((request: { url: URL; body: unknown }) => unknown);
/** By method and path, such as 'GET /api/overview'. Only listed calls succeed. */
export type Answers = Record<string, Answer>;

export const failWith = (code: WireErrorCode, details?: unknown) => () =>
  new Response(JSON.stringify({ error: { code, message: 'secret detail', details } }), { status: ERROR_STATUS[code] });

class FakeSocket {
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  readonly url: string;
  constructor(url: URL | string) {
    this.url = String(url);
    sockets.push(this);
  }
  close() {}
}
let sockets: FakeSocket[] = [];
let unread = 0;
/** Answers the page has got but not read to the end. A request without an answer doesn't count. */
export const unreadAnswers = (): number => unread;

const watched = (response: Response): Response => {
  const read = response.text.bind(response);
  unread++;
  response.text = () => read().finally(() => unread--);
  const readFile = response.blob.bind(response);
  response.blob = () => readFile().finally(() => unread--);
  return response;
};

/** Install before rendering. The test is responsible for `vi.unstubAllGlobals()`. */
export const installDaemon = (answers: Answers = {}) => {
  sockets = [];
  unread = 0;
  const calls: { call: string; body: unknown }[] = [];
  const table: Answers = {
    'GET /api/overview': overview(),
    'GET /api/projects/p1/snapshot': snapshot(),
    'GET /api/sessions/s1/timeline': { items: [], nextBefore: null, seq: 10 },
    'GET /api/system': system(),
    'GET /api/auth/me': { device: { id: 'd1', name: 'Edge, Windows', kind: 'local', createdAt: 1, lastSeenAt: 1, revokedAt: null }, local: true },
    'GET /api/setup': setup(),
    ...answers,
  };
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, window.location.href);
      const call = `${init.method ?? 'GET'} ${url.pathname}`;
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ call, body });
      if (!(call in table)) return watched(failWith('not_found')());
      const answer = table[call];
      const result = typeof answer === 'function' ? await (answer as (request: unknown) => unknown)({ url, body }) : answer;
      return watched(result instanceof Response ? result : new Response(JSON.stringify(result)));
    }),
  );

  const send = (...frames: ServerFrame[]) => frames.forEach(frame => sockets.at(-1)!.onmessage?.({ data: JSON.stringify(frame) }));
  return {
    answers: table,
    /** Requests that change something. */
    changes: () => calls.filter(({ call }) => !call.startsWith('GET')),
    calls,
    sockets: () => sockets,
    goOnline: () => send({ t: 'hello', epoch: 'e1', latestSeq: 10, version: '1' }, { t: 'caught_up', seq: 10 }),
    sendEvents: (...events: StoredEvent[]) => send(...events.map(event => ({ t: 'event' as const, event }))),
  };
};
