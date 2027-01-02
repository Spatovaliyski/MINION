import { OrcError } from '@orc/contracts';
import { VideosService } from 'services/Videos';
import { HttpClient } from 'utils/http';

const fetchMock = vi.fn<typeof fetch>();

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status });

const request = () => {
  const [url, init] = fetchMock.mock.calls[0]!;
  return { url: String(url), init: init!, headers: new Headers(init!.headers) };
};

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(OrcError);
  return error as OrcError;
};

describe('HttpClient', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('should send the cookie only to the same origin and return the body', async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }));

    const result = await new HttpClient().get('/api/things');

    expect(result).toEqual({ ok: true });
    expect(request().url).toBe('/api/things');
    expect(request().init.method).toBe('GET');
    expect(request().init.credentials).toBe('same-origin');
    expect(request().headers.has('content-type')).toBe(false);
  });

  it.each(['post', 'put', 'patch'] as const)('should send JSON with %s', async method => {
    fetchMock.mockResolvedValue(reply(200, {}));

    await new HttpClient()[method]('/api/things', { name: 'a' });

    expect(request().init.method).toBe(method.toUpperCase());
    expect(request().init.body).toBe('{"name":"a"}');
    expect(request().headers.get('content-type')).toBe('application/json');
  });

  it('should build a contract route from its parts', async () => {
    fetchMock.mockResolvedValue(reply(200, { sessions: [] }));

    await new HttpClient().call('listSessions', { params: { id: 'p 1' }, query: { archived: true } });

    expect(request().url).toBe('/api/projects/p%201/sessions?archived=true');
    expect(request().init.method).toBe('GET');
  });

  it('should carry the code, message and details the daemon sent', async () => {
    fetchMock.mockResolvedValue(reply(409, { error: { code: 'stale', message: 'Moved on', details: 1 } }));

    const error = await failure(new HttpClient().post('/api/x'));

    expect([error.code, error.message, error.details]).toEqual(['stale', 'Moved on', 1]);
  });

  it.each([
    ['the network fails', () => Promise.reject(new TypeError('Failed to fetch')), 'offline'],
    ['the request times out', () => Promise.reject(new DOMException('late', 'TimeoutError')), 'offline'],
    ['a proxy answers for a daemon that is down', () => Promise.resolve(reply(502, '<html>')), 'offline'],
    ['the dev proxy answers with an empty 500', () => Promise.resolve(reply(500)), 'offline'],
    ['something else refuses without a body', () => Promise.resolve(reply(404, 'nope')), 'internal'],
    ['a success is not JSON', () => Promise.resolve(reply(200, '<html>')), 'internal'],
    ['an unknown code is sent', () => Promise.resolve(reply(400, { error: { code: 'new', message: 'm' } })), 'internal'],
  ])('should report a typed error when %s', async (_, respond, code) => {
    fetchMock.mockImplementation(respond);

    expect((await failure(new HttpClient().get('/api/x'))).code).toBe(code);
  });

  it('should send a whole file, say how far it is, and stop when it is told to', async () => {
    class Request {
      static last: Request;
      upload: { onprogress?: (event: { loaded: number; total: number }) => void } = {};
      headers: Record<string, string> = {};
      onload = () => {};
      onerror = () => {};
      onabort = () => {};
      onloadend = () => {};
      status = 200;
      responseText = '{"id":"v"}';
      constructor() {
        Request.last = this;
      }
      open = vi.fn();
      setRequestHeader = (name: string, value: string) => void (this.headers[name] = value);
      send = vi.fn();
      abort = () => this.onabort();
    }
    vi.stubGlobal('XMLHttpRequest', Request);
    const service = new VideosService('');
    const onProgress = vi.fn();
    const file = new Blob(['video']);
    const sent = service.upload('a b', file, { onProgress });
    Request.last.upload.onprogress!({ loaded: 1, total: 4 });
    Request.last.onload();
    expect(await sent).toEqual({ id: 'v' });
    expect(Request.last.open).toHaveBeenCalledWith('POST', '/api/projects/a%20b/videos');
    expect(Request.last.headers).toEqual({ 'content-type': 'application/octet-stream' });
    expect(Request.last.send).toHaveBeenCalledWith(file);
    expect(onProgress).toHaveBeenCalledWith(0.25);

    const refused = service.upload('a', file, {});
    Object.assign(Request.last, { status: 400, responseText: JSON.stringify({ error: { code: 'invalid', message: 'No video' } }) });
    Request.last.onload();
    await expect(refused).rejects.toMatchObject({ code: 'invalid' });

    const stop = new AbortController();
    const stopped = service.upload('a', file, { signal: stop.signal });
    stop.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    vi.unstubAllGlobals();
  });

  it('should not call a request the caller aborted offline', async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(new DOMException('stop', 'AbortError'));

    const promise = new HttpClient().get('/api/x', { signal: controller.signal });

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});
