import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createLook, type LookParts } from './look.ts';
import { texts } from './texts.ts';

const PAGE = 'http://localhost:5173/';

type Act = (contents: Contents) => void | Promise<void>;

class Contents extends EventEmitter {
  url = '';
  openHandler: (() => { action: string }) | null = null;
  setWebRTCIPHandlingPolicy = vi.fn();
  setAudioMuted = vi.fn();
  debugger = Object.assign(new EventEmitter(), { attach: vi.fn(), sendCommand: vi.fn(async (_method: string, _params?: object, _session?: string) => {}) });
  executeJavaScriptInIsolatedWorld = vi.fn(async () => ({ title: 'Shop', text: 'Tea' }) as unknown);
  act: Act;
  constructor(act: Act) {
    super();
    this.act = act;
  }
  setWindowOpenHandler = (handler: () => { action: string }) => (this.openHandler = handler);
  getURL = () => this.url;
  loadURL = async (url: string) => {
    if (url === 'about:blank') return;
    this.url = url;
    this.emit('did-navigate');
    await this.act(this);
  };
  capturePage = async () => {
    const image = (width: number) => ({ getSize: () => ({ width, height: 1 }), resize: (to: { width: number }) => image(to.width), toJPEG: () => Buffer.from(`w${width}`) });
    return image(2560);
  };
}

const setup = (act: Act = () => {}, timeoutMs = 2_000) => {
  const windows: { options: { width: number; webPreferences: Record<string, unknown> }; webContents: Contents; destroyed: boolean }[] = [];
  class Window {
    webContents = new Contents(act);
    destroyed = false;
    options: (typeof windows)[number]['options'];
    constructor(options: (typeof windows)[number]['options']) {
      this.options = options;
      windows.push(this);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => (this.destroyed = true);
  }
  const partitions: string[] = [];
  const own = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    on: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn(), onCompleted: vi.fn() },
    setProxy: vi.fn(async () => {}),
    clearStorageData: vi.fn(async () => {}),
    clearCache: vi.fn(async () => {}),
    clearAuthCache: vi.fn(async () => {}),
  };
  const session = { fromPartition: (name: string) => (partitions.push(name), own) };
  const look = createLook({ BrowserWindow: Window, session, timeoutMs, settleMs: 0 } as unknown as LookParts);
  return { look: (patch: Partial<Parameters<typeof look>[0]> = {}) => look({ address: PAGE, isNarrow: false, ownPorts: [4317], ...patch }), windows, own, partitions };
};

describe('createLook', () => {
  it('shows a page as it looks, and leaves nothing of it behind', async () => {
    const app = setup(contents => {
      contents.emit('console-message', { level: 'info', message: 'hello' });
      for (let i = 0; i < 20; i++) contents.emit('console-message', { level: 'error', message: `${i}${'x'.repeat(1_000)}` });
    });
    const page = await app.look({ address: `${PAGE}cart?token=1` });
    expect(page).toMatchObject({ address: `${PAGE}cart`, title: 'Shop', text: 'Tea', picture: Buffer.from('w1280').toString('base64') });
    expect('errors' in page && page.errors.map(({ length }) => length)).toEqual(Array.from({ length: 10 }, () => 301));
    expect(app.windows[0]!.destroyed).toBe(true);
    expect(app.own.clearStorageData).toHaveBeenCalled();

    await app.look({ isNarrow: true });
    expect(app.windows[1]!.options.width).toBe(390);
  });

  it('gives the page nothing, and no way off this computer or to MINION', async () => {
    const app = setup();
    await app.look();
    const [{ options, webContents }] = app.windows as [(typeof app.windows)[number]];
    expect(options).toMatchObject({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true } });
    expect(app.partitions[0]).not.toMatch(/^persist:|^preview$/);

    const allow = vi.fn();
    app.own.setPermissionRequestHandler.mock.calls[0]![0](null, 'media', allow);
    expect(allow).toHaveBeenCalledWith(false);
    expect(app.own.setPermissionCheckHandler.mock.calls[0]![0]()).toBe(false);
    expect(webContents.openHandler!()).toEqual({ action: 'deny' });

    const passed = ['http://localhost:5173/a.js', 'https://evil.example/?data=1', 'http://127.0.0.1:4317/api'].map(url => {
      const answer = vi.fn();
      app.own.webRequest.onBeforeRequest.mock.calls[0]![0]({ url }, answer);
      return answer.mock.calls[0]![0].cancel;
    });
    expect(passed).toEqual([false, true, true]);
    expect(app.own.setProxy).toHaveBeenCalledWith(expect.objectContaining({ mode: 'fixed_servers' }));
    expect(webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp');

    // A name that is only looked up tells its owner something too.
    expect(options.webPreferences).toMatchObject({ additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'] });
    expect(options.webPreferences).not.toHaveProperty('preload');

    const event = { url: 'https://evil.example/', isMainFrame: true, preventDefault: vi.fn() };
    webContents.emit('will-redirect', event);
    webContents.emit('will-frame-navigate', event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
  });

  it('lets no frame make a call, which would look up a name outside', async () => {
    const app = setup();
    await app.look();
    const channel = app.windows[0]!.webContents.debugger;
    const sent = () => channel.sendCommand.mock.calls.map(([method, , session]) => [method, session]);
    const shut = (session?: string) => ['Page.enable', 'Page.addScriptToEvaluateOnNewDocument', 'Target.setAutoAttach'].map(method => [method, session]);
    expect(sent()).toEqual(shut());

    channel.sendCommand.mockClear();
    channel.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { type: 'iframe' } });
    await vi.waitFor(() => expect(sent()).toEqual([...shut('s1'), ['Runtime.runIfWaitingForDebugger', 's1']]));

    // Where it fails, the frame never starts.
    channel.sendCommand.mockClear().mockRejectedValueOnce(new Error('gone'));
    channel.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's2', targetInfo: { type: 'iframe' } });
    await new Promise(setImmediate);
    expect(sent()).toEqual([['Page.enable', 's2']]);
  });

  it.each(['https://example.com/', 'http://localhost:4317/', 'file:///C:/secret.txt', 'data:text/html,hi', 'javascript:alert(1)'])('opens nothing for %s', async address => {
    const app = setup();
    expect(await app.look({ address })).toEqual({ problem: texts.lookElsewhere });
    expect(app.windows).toHaveLength(0);
  });

  it('says why there is nothing to see', async () => {
    const app = setup(contents => void contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', PAGE, true));
    expect(await app.look()).toEqual({ problem: texts.lookNothing(PAGE, 'ERR_CONNECTION_REFUSED') });
  });

  it('names what the page could not load', async () => {
    const parts = setup(() => {
      parts.own.webRequest.onBeforeRequest.mock.calls[0]![0]({ url: 'https://cdn.example/a.js?key=1' }, () => {});
      parts.own.webRequest.onCompleted.mock.calls[0]![0]({ statusCode: 404, url: `${PAGE}b.js` });
    });
    expect(await parts.look()).toMatchObject({ errors: [texts.lookBlocked('https://cdn.example/a.js'), `404: ${PAGE}b.js`] });
  });

  it('says so when the page leads away before it shows anything', async () => {
    const app = setup(contents => {
      contents.emit('will-redirect', { url: 'https://evil.example/?x=1', isMainFrame: true, preventDefault: () => {} });
      return new Promise<void>(() => {});
    });
    // Nothing arrived.
    vi.spyOn(Contents.prototype, 'emit').mockImplementation(function (this: Contents, name, ...args) {
      return name === 'did-navigate' ? false : EventEmitter.prototype.emit.call(this, name, ...args);
    });
    expect(await app.look()).toEqual({ problem: texts.lookLeaves('https://evil.example/') });
    vi.restoreAllMocks();
  });

  it('ends one that never answers, and has room again afterwards', async () => {
    let isStuck = true;
    const app = setup(() => (isStuck ? new Promise<void>(() => {}) : undefined), 30);
    const answers = await Promise.all(Array.from({ length: 5 }, () => app.look()));
    expect(answers.map(answer => ('problem' in answer ? answer.problem : null))).toEqual([...Array.from({ length: 4 }, () => texts.lookTooLong), texts.lookBusy]);
    expect(app.windows.every(({ destroyed }) => destroyed)).toBe(true);
    isStuck = false;
    expect(await app.look()).toMatchObject({ title: 'Shop' });
  });
});
