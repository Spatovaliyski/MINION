import { setTimeout as sleep } from 'node:timers/promises';
import type { FromDaemon, LookedPage } from '@orc/contracts';
import type { BrowserWindow, Session, WebContents } from 'electron';
import { mayLook, shownAddress } from './previewRules.ts';
import { texts } from './texts.ts';

/** Shorter than the daemon waits. */
const TIMEOUT_MS = 20_000;
/** A page that still loads by then is shown as far as it came. */
const LOAD_MS = 10_000;
/** Most pages draw themselves after they were loaded. */
const SETTLE_MS = 1_000;
const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 390, height: 844 };
const MAX_AT_ONCE = 4;
const MAX_TEXT_CHARS = 4_000;
const MAX_TITLE_CHARS = 200;
const MAX_ERRORS = 10;
const MAX_ERROR_CHARS = 300;
const JPEG_QUALITY = 75;
/** A load that another one replaced. */
const ABORTED = -3;
/** The page's own scripts can't change what is read in a world apart from theirs. */
const READING_WORLD = 999;
/**
 * To be off in the whole app. It gives a sandboxed frame a process of its own that doesn't wait for `withoutCalls`. Frames
 * of other sites still get one, and wait.
 */
export const OWN_PROCESS_FRAMES = 'IsolateSandboxedIframes';
/** Nothing listens there. */
const DEAD_PROXY = 'http://127.0.0.1:9';

export type Look = Pick<Extract<FromDaemon, { type: 'look' }>, 'address' | 'isNarrow' | 'ownPorts'>;

export interface LookParts {
  BrowserWindow: typeof BrowserWindow;
  session: Pick<typeof import('electron').session, 'fromPartition'>;
  timeoutMs?: number;
  loadMs?: number;
  settleMs?: number;
}

const cutTo = (text: unknown, chars: number): string => (typeof text === 'string' ? (text.length > chars ? `${text.slice(0, chars)}…` : text) : '');

const add = (errors: string[], message: string): void => {
  const text = cutTo(message, MAX_ERROR_CHARS);
  if (errors.length < MAX_ERRORS && !errors.includes(text)) errors.push(text);
};

/** Looking up a name already tells its owner something, and this does so without asking the lines below. */
const NO_CALLS = "for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) delete globalThis[name];";
const NO_PREFETCH = '--blink-settings=dnsPrefetchingEnabled=false';

const guard = async (own: Session, ownPorts: readonly number[], report: (problem: string) => void): Promise<void> => {
  own.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.webRequest.onBeforeRequest(({ url }, answer) => {
    const isAllowed = mayLook(url, ownPorts);
    if (!isAllowed) report(texts.lookBlocked(shownAddress(url)));
    answer({ cancel: !isAllowed });
  });
  own.webRequest.onCompleted(({ statusCode, url }) => {
    if (statusCode >= 400) report(`${statusCode}: ${shownAddress(url)}`);
  });
  // For what never passes the line above. Chromium goes round a proxy for this computer only.
  await own.setProxy({ mode: 'fixed_servers', proxyRules: DEAD_PROXY });
};

/**
 * Takes calls away from the page in each of its frames, before a script of the page runs there. To find the relay of a call,
 * Chromium looks up its name without asking anything above, and there is no setting against it. Tried in the real app with
 * every kind of frame: it holds only while OWN_PROCESS_FRAMES is off.
 */
const withoutCalls = async (contents: WebContents): Promise<void> => {
  const { debugger: channel } = contents;
  const shut = async (sessionId?: string) => {
    await channel.sendCommand('Page.enable', {}, sessionId);
    await channel.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: NO_CALLS, runImmediately: true }, sessionId);
    // A frame in a process of its own waits until this was done for it too.
    await channel.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  };
  // Nobody answers on the channel before there is a page.
  await contents.loadURL('about:blank');
  channel.attach('1.3');
  channel.on('message', (_event, method, { sessionId, targetInfo }) => {
    if (method !== 'Target.attachedToTarget') return;
    // Only pages can make calls. One where it fails never starts.
    const isFrame = targetInfo.type === 'iframe' || targetInfo.type === 'page';
    void (isFrame ? shut(sessionId) : Promise.resolve()).then(() => channel.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId)).catch(() => {});
  });
  await shut();
};

const guardPage = (contents: WebContents, ownPorts: readonly number[], leave: (address: string) => void): void => {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.setAudioMuted(true);
  const stay = (event: { preventDefault(): void; url: string; isMainFrame: boolean }) => {
    if (!event.isMainFrame || mayLook(event.url, ownPorts)) return;
    event.preventDefault();
    leave(event.url);
  };
  contents.on('will-frame-navigate', stay);
  contents.on('will-redirect', stay);
  contents.on('will-prevent-unload', event => event.preventDefault());
  contents.on('select-client-certificate', (event, _url, _list, choose) => {
    event.preventDefault();
    (choose as () => void)();
  });
  contents.on('select-bluetooth-device', (event, _devices, choose) => {
    event.preventDefault();
    choose('');
  });
};

/**
 * Lets an agent see a page that runs on this computer, in a window that nobody sees. The page is as little trusted as the
 * agent that wrote it: it starts without any sign-in, leaves nothing behind, and reaches nothing but this computer.
 */
export const createLook = ({ BrowserWindow, session, timeoutMs = TIMEOUT_MS, loadMs = LOAD_MS, settleMs = SETTLE_MS }: LookParts): ((wanted: Look) => Promise<LookedPage | { problem: string }>) => {
  // Electron keeps a session for as long as the app runs, so they are used again.
  const free = Array.from({ length: MAX_AT_ONCE }, (_, i) => `look-${i}`);
  const prevented = new Set<string>();

  const see = async (contents: WebContents, address: string, size: typeof WIDE, ownPorts: readonly number[], errors: string[]): Promise<LookedPage | { problem: string }> => {
    contents.on('console-message', ({ level, message }) => {
      if (level === 'error') add(errors, message);
    });
    await withoutCalls(contents);
    let problem: string | null = null;
    let isThere = false;
    contents.on('did-navigate', () => (isThere = true));
    contents.on('did-fail-load', (_event, code, name, url, isMainFrame) => {
      if (isMainFrame && code !== ABORTED) problem = texts.lookNothing(shownAddress(url), name);
    });
    await new Promise<void>(done => {
      // Sent away before it showed anything. Afterwards it only stays where it is.
      guardPage(contents, ownPorts, to => {
        if (!isThere) problem = texts.lookLeaves(shownAddress(to));
        done();
      });
      void Promise.race([contents.loadURL(address).catch(() => {}), sleep(loadMs, undefined, { ref: false })]).then(() => done());
    });
    if (problem) return { problem };
    if (!isThere) return { problem: texts.lookTooLong };
    await sleep(settleMs);
    const read = (await contents.executeJavaScriptInIsolatedWorld(READING_WORLD, [
      { code: `({ title: document.title, text: (document.body ? document.body.innerText : '').slice(0, ${MAX_TEXT_CHARS + 1}) })` },
    ])) as { title?: unknown; text?: unknown } | null;
    const image = await contents.capturePage();
    if (problem) return { problem };
    const picture = image.getSize().width > size.width ? image.resize({ width: size.width }) : image;
    return {
      address: shownAddress(contents.getURL()),
      title: cutTo(read?.title, MAX_TITLE_CHARS),
      text: cutTo(read?.text, MAX_TEXT_CHARS),
      errors,
      picture: picture.toJPEG(JPEG_QUALITY).toString('base64'),
    };
  };

  return async ({ address, isNarrow, ownPorts }) => {
    if (!mayLook(address, ownPorts) || !/^https?:/i.test(address)) return { problem: texts.lookElsewhere };
    const partition = free.pop();
    if (!partition) return { problem: texts.lookBusy };
    const own = session.fromPartition(partition);
    let window: BrowserWindow | null = null;
    try {
      const errors: string[] = [];
      await guard(own, ownPorts, problem => add(errors, problem));
      if (!prevented.has(partition)) {
        prevented.add(partition);
        own.on('will-download', event => event.preventDefault());
      }
      const size = isNarrow ? NARROW : WIDE;
      window = new BrowserWindow({
        ...size,
        show: false,
        frame: false,
        skipTaskbar: true,
        // No preload: the page gets nothing from this app. Offscreen, it draws although nobody sees it.
        webPreferences: { partition, offscreen: true, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, navigateOnDragDrop: false, disableDialogs: true, backgroundThrottling: false, additionalArguments: [NO_PREFETCH] },
      });
      const late = sleep(timeoutMs, { problem: texts.lookTooLong }, { ref: false });
      return await Promise.race([see(window.webContents, address, size, ownPorts, errors), late]);
    } catch (error) {
      return { problem: error instanceof Error ? cutTo(error.message, MAX_ERROR_CHARS) : texts.lookTooLong };
    } finally {
      if (window && !window.isDestroyed()) window.destroy();
      await Promise.all([own.clearStorageData(), own.clearCache(), own.clearAuthCache()]).catch(() => {});
      free.push(partition);
    }
  };
};
