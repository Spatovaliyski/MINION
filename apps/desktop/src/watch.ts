import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type { VideoLook, VideoSeen } from '@orc/contracts';
import type { BrowserWindow, Session } from 'electron';
import { texts } from './texts.ts';

/** Shorter than the daemon waits, and longer than the page itself takes its time for. */
const TIMEOUT_MS = 32_000;
/** No host of this name can exist, and nothing of it leaves the app: every request ends in `answerFrom`. */
const ORIGIN = 'https://video.invalid';
const PAGE = `${ORIGIN}/`;
const SCRIPT = `${ORIGIN}/page.js`;
const FILE = `${ORIGIN}/file`;
const PARTITION = 'watch';
/** Nothing listens there. */
const DEAD_PROXY = 'http://127.0.0.1:9';
const POLICY = "default-src 'none'; script-src 'self'; connect-src 'self'; media-src 'self'";
const MAX_ERROR_CHARS = 300;

export interface WatchParts {
  BrowserWindow: typeof BrowserWindow;
  session: Pick<typeof import('electron').session, 'fromPartition'>;
  /** What runs in the window. */
  script?: string;
  timeoutMs?: number;
}

/** The part of the file that was asked for, never all of it in memory. */
const partOf = async ({ file, type }: VideoLook, range: string | null): Promise<Response> => {
  const { size } = await stat(file);
  const asked = /^bytes=(\d+)-(\d*)$/.exec(range ?? 'bytes=0-');
  const start = Number(asked?.[1] ?? size);
  const end = Math.min(size - 1, asked?.[2] ? Number(asked[2]) : size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
    status: 206,
    headers: { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` },
  });
};

/**
 * Lets an agent see more of a video that the owner attached. A video file is as little trusted as the web, so it is read in
 * a sandboxed window that nobody sees, which reaches nothing but this one file. Each look gets a new window.
 */
export const createWatch = ({ BrowserWindow, session, script = path.join(__dirname, 'watchPage.js'), timeoutMs = TIMEOUT_MS }: WatchParts): ((wanted: VideoLook) => Promise<VideoSeen | { problem: string }>) => {
  let current: VideoLook | null = null;
  let own: Session | null = null;

  const answerFrom = async (request: Request): Promise<Response> => {
    try {
      if (current && request.url === PAGE) return new Response('<!doctype html><meta charset="utf-8"><script src="/page.js"></script>', { headers: { 'content-type': 'text/html', 'content-security-policy': POLICY } });
      if (current && request.url === SCRIPT) return new Response(await readFile(script), { headers: { 'content-type': 'text/javascript' } });
      if (current && request.url === FILE) return await partOf(current, request.headers.get('range'));
    } catch {
      // Such as a file that was deleted meanwhile.
    }
    return new Response(null, { status: 404 });
  };

  /** Electron keeps a session for as long as the app runs, so it is made once. */
  const open = async (): Promise<Session> => {
    if (own) return own;
    const made = session.fromPartition(PARTITION);
    made.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    made.setPermissionCheckHandler(() => false);
    made.setDevicePermissionHandler(() => false);
    made.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !url.startsWith(PAGE) }));
    made.on('will-download', event => event.preventDefault());
    made.protocol.handle('https', answerFrom);
    await made.setProxy({ mode: 'fixed_servers', proxyRules: DEAD_PROXY });
    return (own = made);
  };

  return async wanted => {
    if (current) return { problem: texts.watchBusy };
    current = wanted;
    let window: BrowserWindow | null = null;
    try {
      const { size } = await stat(wanted.file);
      await open();
      window = new BrowserWindow({
        width: 320,
        height: 240,
        show: false,
        frame: false,
        skipTaskbar: true,
        webPreferences: { partition: PARTITION, offscreen: true, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, navigateOnDragDrop: false, disableDialogs: true, backgroundThrottling: false },
      });
      const { webContents: contents } = window;
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.setAudioMuted(true);
      contents.on('will-frame-navigate', event => event.preventDefault());
      const gone = new Promise<{ problem: string }>(done => contents.on('render-process-gone', () => done({ problem: texts.watchNothing })));
      const see = async (): Promise<VideoSeen> => {
        await contents.loadURL(PAGE);
        const { fromMs, toMs, moments, type } = wanted;
        return contents.executeJavaScript(`seeVideo(${JSON.stringify({ type, fromMs, toMs, moments })}, ${size})`) as Promise<VideoSeen>;
      };
      return await Promise.race([see(), gone, sleep(timeoutMs, { problem: texts.watchTooLong }, { ref: false })]);
    } catch (error) {
      return { problem: error instanceof Error ? `${texts.watchNothing}: ${error.message}`.slice(0, MAX_ERROR_CHARS) : texts.watchNothing };
    } finally {
      if (window && !window.isDestroyed()) window.destroy();
      await Promise.all([own?.clearStorageData(), own?.clearCache()]).catch(() => {});
      current = null;
    }
  };
};
