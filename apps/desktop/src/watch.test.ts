import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { texts } from './texts.ts';
import { createWatch, type WatchParts } from './watch.ts';

const folder = mkdtempSync(path.join(os.tmpdir(), 'watch-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const file = path.join(folder, 'video');
const script = path.join(folder, 'page.js');
writeFileSync(file, '0123456789');
writeFileSync(script, 'run()');

const wanted = { file, type: 'video/mp4' as const, fromMs: 100, toMs: 900, moments: 9 };
const seen = { sheets: [{ picture: 'AAAA', moments: [100] }], isLabelled: true, everyMs: 30, untilMs: 900 };

const setup = (act: (contents: EventEmitter) => Promise<unknown> = async () => seen, timeoutMs = 2_000) => {
  const windows: { options: Record<string, unknown>; destroyed: boolean; code: string }[] = [];
  let answer: (request: Request) => Promise<Response> = async () => new Response();
  class Window {
    destroyed = false;
    code = '';
    options: Record<string, unknown>;
    webContents = Object.assign(new EventEmitter(), {
      setWebRTCIPHandlingPolicy: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      setAudioMuted: vi.fn(),
      loadURL: vi.fn(async () => {}),
      executeJavaScript: (code: string) => {
        this.code = code;
        return act(this.webContents);
      },
    });
    constructor(options: Record<string, unknown>) {
      this.options = options;
      windows.push(this);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => (this.destroyed = true);
  }
  const own = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    on: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() },
    protocol: { handle: vi.fn((_scheme: string, handler: typeof answer) => (answer = handler)) },
    setProxy: vi.fn(async () => {}),
    clearStorageData: vi.fn(async () => {}),
    clearCache: vi.fn(async () => {}),
  };
  const watch = createWatch({ BrowserWindow: Window, session: { fromPartition: () => own }, script, timeoutMs } as unknown as WatchParts);
  const ask = (url: string, range?: string) => answer(new Request(url, range ? { headers: { range } } : {}));
  return { watch, windows, own, ask };
};

describe('createWatch', () => {
  it('reads a video in a shut window, and leaves nothing behind', async () => {
    const app = setup();
    expect(await app.watch(wanted)).toEqual(seen);
    await app.watch(wanted);

    expect(app.windows).toHaveLength(2);
    expect(app.windows.every(({ destroyed }) => destroyed)).toBe(true);
    expect(app.windows[0]!.options).toMatchObject({ show: false, webPreferences: { partition: 'watch', sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true } });
    // Where the file is stays here.
    expect(app.windows[0]!.code).toBe('seeVideo({"type":"video/mp4","fromMs":100,"toMs":900,"moments":9}, 10)');
    expect(app.own.protocol.handle).toHaveBeenCalledTimes(1);
    expect(app.own.clearStorageData).toHaveBeenCalledTimes(2);
  });

  it('gives the window its page and this one file, and only while it looks', async () => {
    const found: unknown[] = [];
    const app = setup(async () => {
      const part = await app.ask('https://video.invalid/file', 'bytes=2-4');
      found.push(part.status, part.headers.get('content-range'), await part.text());
      found.push((await app.ask('https://video.invalid/file', 'bytes=10-')).status, (await app.ask('https://video.invalid/file', 'bytes=-1')).status);
      found.push(await (await app.ask('https://video.invalid/page.js')).text());
      for (const url of ['https://video.invalid/../watch.test.ts', 'https://video.invalid/file?x', 'https://example.com/file']) found.push((await app.ask(url)).status);
      return seen;
    });
    await app.watch(wanted);
    expect(found).toEqual([206, 'bytes 2-4/10', '234', 416, 416, 'run()', 404, 404, 404]);
    expect((await app.ask('https://video.invalid/file')).status).toBe(404);

    const check = app.own.webRequest.onBeforeRequest.mock.calls[0]![0] as (details: { url: string }, answer: (given: { cancel: boolean }) => void) => void;
    const isCancelled = (url: string) => new Promise(done => check({ url }, ({ cancel }) => done(cancel)));
    expect(await isCancelled('https://video.invalid/file')).toBe(false);
    for (const url of ['https://video.invalid.example.com/', 'http://localhost:4317/', 'file:///c:/']) expect(await isCancelled(url)).toBe(true);
  });

  it('gives up on one that hangs, breaks or is gone, and reads the next', async () => {
    const acts: ((contents: EventEmitter) => Promise<unknown>)[] = [
      () => new Promise(() => {}),
      contents => (contents.emit('render-process-gone'), new Promise(() => {})),
      async () => Promise.reject(new Error('no pictures')),
      async () => seen,
    ];
    const app = setup(contents => acts.shift()!(contents), 50);
    expect(await app.watch(wanted)).toEqual({ problem: texts.watchTooLong });
    expect(await app.watch(wanted)).toEqual({ problem: texts.watchNothing });
    expect(await app.watch(wanted)).toEqual({ problem: `${texts.watchNothing}: no pictures` });
    expect(await app.watch({ ...wanted, file: path.join(folder, 'none') })).toMatchObject({ problem: expect.stringContaining(texts.watchNothing) });
    expect(await app.watch(wanted)).toEqual(seen);
    expect(app.windows.every(({ destroyed }) => destroyed)).toBe(true);
  });

  it('reads one at a time', async () => {
    const app = setup();
    const [first, second] = await Promise.all([app.watch(wanted), app.watch(wanted)]);
    expect(first).toEqual(seen);
    expect(second).toEqual({ problem: texts.watchBusy });
  });
});
