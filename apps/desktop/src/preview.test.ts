import { EventEmitter } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreview, type Minion, type PreviewParts } from './preview.ts';
import { texts } from './texts.ts';

const MINION = 'http://orchestrator.localhost:4317';
const FRAME = path.resolve('preview.html');
const PNG = 'data:image/png;base64,AAAA';

class Contents extends EventEmitter {
  url = '';
  destroyed = false;
  openHandler: (() => { action: string }) | null = null;
  send = vi.fn();
  reload = vi.fn();
  loadURL = vi.fn(async (url: string) => {
    this.url = url;
    this.emit('did-navigate');
  });
  navigationHistory = { canGoBack: vi.fn(() => false), goBack: vi.fn() };
  capturePage = vi.fn(async () => image(800, 600));
  focus = vi.fn();
  getZoomFactor = () => 1;
  loadFile = vi.fn(async () => {});
  setWindowOpenHandler = (handler: () => { action: string }) => (this.openHandler = handler);
  getURL = () => this.url;
  isDestroyed = () => this.destroyed;
  close = () => {
    this.destroyed = true;
    this.emit('destroyed');
  };
}

const image = (width: number, height: number) => {
  const self = {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    resize: vi.fn((to: { width?: number; height?: number }) => image(to.width ?? width, to.height ?? height)),
    toDataURL: () => `data:image/png;base64,${width}x${height}`,
  };
  return self;
};

const setup = ({ isRemote = false, saved = {} as Record<string, string> } = {}) => {
  const windows: Window[] = [];
  const views: View[] = [];
  const handled = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const session = {
    permission: null as unknown as (contents: unknown, name: string, allow: (value: boolean) => void) => void,
    check: null as unknown as () => boolean,
    device: null as unknown as () => boolean,
    download: null as unknown as (event: { preventDefault(): void }) => void,
    request: null as unknown as (details: { url: string }, answer: (value: { cancel: boolean }) => void) => void,
  };
  const partitions: string[] = [];

  class Window extends EventEmitter {
    webContents = new Contents();
    options: { webPreferences: Record<string, unknown> };
    destroyed = false;
    removeMenu = vi.fn();
    loadFile = vi.fn(async () => {});
    contentView = { addChildView: vi.fn() };
    constructor(options: { webPreferences: Record<string, unknown> }) {
      super();
      this.options = options;
      windows.push(this);
    }
    getContentBounds = () => ({ width: 1000, height: 700 });
    isDestroyed = () => this.destroyed;
    close = () => {
      this.destroyed = true;
      this.emit('closed');
    };
  }

  class View {
    /** As in Electron, a view has no page any more once that is destroyed. */
    readonly contents = new Contents();
    get webContents(): Contents {
      return (this.contents.destroyed ? undefined : this.contents)!;
    }
    options: { webPreferences: Record<string, unknown> };
    setBounds = vi.fn();
    setVisible = vi.fn();
    constructor(options: { webPreferences: Record<string, unknown> }) {
      this.options = options;
      views.push(this);
    }
  }

  const electron = {
    BrowserWindow: Window,
    WebContentsView: View,
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handled.set(channel, fn),
      on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handled.set(channel, fn),
    },
    session: {
      fromPartition: (name: string) => {
        partitions.push(name);
        return {
          setPermissionRequestHandler: (fn: typeof session.permission) => (session.permission = fn),
          setPermissionCheckHandler: (fn: typeof session.check) => (session.check = fn),
          setDevicePermissionHandler: (fn: typeof session.device) => (session.device = fn),
          on: (_event: string, fn: typeof session.download) => (session.download = fn),
          webRequest: { onBeforeRequest: (fn: typeof session.request) => (session.request = fn) },
        };
      },
    },
  };

  const page = new Contents();
  const shown = Object.assign(new EventEmitter(), { webContents: page, contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }, isDestroyed: () => false });
  let minion: Minion | null = { window: shown as unknown as Minion['window'], origin: MINION, isRemote };
  const stored = new Map(Object.entries(saved));
  const bringUp = vi.fn();
  const preview = createPreview({
    electron: electron as unknown as PreviewParts['electron'],
    minion: () => minion,
    bringUp,
    frame: { file: FRAME, preload: 'previewPreload.cjs' },
    addresses: { get: key => stored.get(key) ?? null, set: (key, address) => void stored.set(key, address) },
    icon: () => ({}) as ReturnType<PreviewParts['icon']>,
    takeTimeoutMs: 1_000,
  });

  const from = (sender: unknown, url: string, parent: object | null = null) => ({ sender, senderFrame: { parent, url } });
  const invoke = (channel: string, event: unknown, ...args: unknown[]) => handled.get(channel)!(event, ...args);
  const fromPage = () => from(page, `${MINION}/projects/p1`);
  const fromBar = () => from(windows.at(-1)!.webContents, pathToFileURL(FRAME).href);
  const openFor = (project = 'p1', to = 'lead') => invoke('page:preview', fromPage(), project, to);
  /** An open preview with a page in it. */
  const openAt = async (address = 'localhost:5173/settings?key=1') => {
    openFor();
    await invoke('preview:go', fromBar(), address);
    const view = views.at(-1)!;
    return { window: windows.at(-1)!, view, add: (mark: object) => invoke('preview:add', fromBar(), mark) as Promise<string | null> };
  };
  /** Over MINION's page: the bar and the previewed page. */
  const placeAt = (place: object | null = {}) => invoke('page:place-preview', fromPage(), place && { projectId: 'p1', to: 'lead', x: 600, y: 50, width: 400, height: 500, ...place });
  const over = (index = 0) => ({ bar: views[index * 2]!, page: views[index * 2 + 1]! });
  const fromOver = (index = 0) => from(over(index).bar.contents, pathToFileURL(FRAME).href);
  const sentMarks = () => page.send.mock.calls.filter(([channel]) => channel === 'page:mark');
  return { shown, placeAt, over, fromOver, windows, views, session, partitions, page, stored, bringUp, preview, from, invoke, fromPage, fromBar, openFor, openAt, sentMarks, setMinion: (next: Minion | null) => (minion = next) };
};

const mark = { picture: PNG, note: ' Make this blue ', x: 0.62, y: 0.184 };

afterEach(() => {
  vi.useRealTimers();
});

describe('opening', () => {
  it('should give the previewed page a partition of its own and no way into the app', () => {
    const app = setup();
    app.openFor();

    expect(app.views[0]!.options.webPreferences).toEqual({
      partition: 'preview',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
    });
    expect(app.views[0]!.options.webPreferences).not.toHaveProperty('preload');
    expect(app.windows[0]!.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, preload: 'previewPreload.cjs' });
    expect(app.partitions).toEqual(['preview']);
    expect(app.views[0]!.setBounds).toHaveBeenCalledWith({ x: 0, y: 76, width: 1000, height: 624 });
  });

  it('should open only for the page of MINION, for its Manager or a role', () => {
    const app = setup();
    const other = new Contents();
    for (const event of [
      app.from(other, `${MINION}/`),
      app.from(app.page, 'https://evil.example/'),
      app.from(app.page, `${MINION}/`, {}),
      { sender: app.page, senderFrame: null },
    ]) {
      app.invoke('page:preview', event, 'p1', 'lead');
    }
    app.openFor('p1', 'task:t1');
    app.openFor('p1', 'owner');
    app.openFor('../p1');
    expect(app.windows).toHaveLength(0);

    app.openFor('p1', 'role:designer');
    expect(app.windows).toHaveLength(1);
  });

  it('should reuse the window of a project and replace it for another one', () => {
    const app = setup({ saved: { [`${MINION}/p1`]: 'http://localhost:5173/' } });
    app.openFor('p1');
    expect(app.views[0]!.webContents.loadURL).toHaveBeenCalledWith('http://localhost:5173/');
    app.openFor('p1', 'role:tester');
    expect(app.windows).toHaveLength(1);
    expect(app.bringUp).toHaveBeenCalledWith(app.windows[0]);

    app.openFor('p2');
    expect(app.windows).toHaveLength(2);
    expect(app.windows[0]!.destroyed).toBe(true);
    expect(app.views[0]!.contents.destroyed).toBe(true);
    // Nothing is known for the other project.
    expect(app.views[1]!.webContents.loadURL).not.toHaveBeenCalled();
  });

  it('should close when the page closes itself', () => {
    const app = setup();
    app.openFor();
    app.views[0]!.webContents.close();
    expect(app.windows[0]!.destroyed).toBe(true);
  });
});

describe('over a part of MINION’s page', () => {
  it('should lie where the page says, and go away without being closed', () => {
    const app = setup({ saved: { [`${MINION}/p1`]: 'http://localhost:5173/' } });
    app.page.getZoomFactor = () => 1.5;
    app.placeAt();
    const { bar, page } = app.over();
    expect(app.windows).toHaveLength(0);
    expect(app.shown.contentView.addChildView.mock.calls).toEqual([[bar], [page]]);
    expect(bar.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 75, width: 600, height: 750 });
    expect(page.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 151, width: 600, height: 674 });
    expect(page.contents.loadURL).toHaveBeenCalledWith('http://localhost:5173/');
    // The same walls as in a window of its own.
    expect(page.options.webPreferences).toMatchObject({ partition: 'preview', sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(page.options.webPreferences).not.toHaveProperty('preload');

    app.placeAt(null);
    expect([bar.setVisible.mock.lastCall, page.setVisible.mock.lastCall]).toEqual([[false], [false]]);
    app.placeAt({ x: 0 });
    expect(app.views).toHaveLength(2);
    expect(page.setVisible.mock.lastCall).toEqual([true]);

    // A reload of MINION's page, which can't say that the place is gone.
    app.page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(bar.setVisible.mock.lastCall).toEqual([true]);
    app.page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(bar.setVisible.mock.lastCall).toEqual([false]);
  });

  it('should be placed only by the page of MINION, and only with a real place', () => {
    const app = setup();
    app.invoke('page:place-preview', app.from(new Contents(), `${MINION}/`), { projectId: 'p1', to: 'lead', x: 0, y: 0, width: 9, height: 9 });
    app.invoke('page:place-preview', app.from(app.page, 'https://evil.example/'), { projectId: 'p1', to: 'lead', x: 0, y: 0, width: 9, height: 9 });
    for (const wrong of [{ x: -1 }, { x: '1' }, { width: Infinity }, { height: NaN }, { projectId: '../p1' }, { to: 'task:t1' }, { to: 'owner' }]) app.placeAt(wrong);
    app.invoke('page:place-preview', app.fromPage());
    app.placeAt(null);
    expect(app.views).toHaveLength(0);
  });

  it('should be one preview with the window, whichever was asked for last', () => {
    const app = setup();
    app.openFor();
    app.placeAt();
    expect(app.windows[0]!.destroyed).toBe(true);
    app.openFor();
    expect(app.windows).toHaveLength(2);
    expect(app.views[1]!.contents.destroyed).toBe(true);
    expect(app.views[2]!.contents.destroyed).toBe(true);
    expect(app.shown.contentView.removeChildView).toHaveBeenCalledTimes(2);
  });

  it('should stay marked while it is moved, and hand over the mark', async () => {
    const app = setup();
    app.placeAt();
    await app.invoke('preview:go', app.fromOver(), 'localhost:5173');
    await app.invoke('preview:capture', app.fromOver());
    app.placeAt({ x: 10 });
    expect(app.over().page.setVisible.mock.lastCall).toEqual([false]);

    const adding = app.invoke('preview:add', app.fromOver(), mark);
    const [, id] = app.sentMarks()[0]!;
    app.invoke('page:mark-taken', app.fromPage(), id, true);
    expect(await adding).toBeNull();
    expect(app.over().page.setVisible.mock.lastCall).toEqual([true]);
    expect(app.page.focus).toHaveBeenCalled();
  });

  it('should start empty when the page closes itself, and end with the window', () => {
    const app = setup({ saved: { [`${MINION}/p1`]: 'http://localhost:5173/' } });
    app.placeAt();
    app.over().page.contents.close();
    expect(app.over().bar.contents.destroyed).toBe(true);
    expect(app.views).toHaveLength(4);
    expect(app.over(1).page.contents.loadURL).not.toHaveBeenCalled();

    app.shown.emit('closed');
    expect(app.views.every(({ contents }) => contents.destroyed)).toBe(true);
    expect(app.views).toHaveLength(4);
  });
});

describe('the previewed page', () => {
  it('should be refused permissions, downloads, new windows and every way to MINION', () => {
    const app = setup();
    app.openFor();
    const allow = vi.fn();
    app.session.permission(null, 'media', allow);
    expect(allow).toHaveBeenCalledWith(false);
    expect(app.session.check()).toBe(false);
    expect(app.session.device()).toBe(false);
    const preventDefault = vi.fn();
    app.session.download({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(app.views[0]!.webContents.openHandler!()).toEqual({ action: 'deny' });

    const answer = vi.fn();
    app.session.request({ url: 'http://localhost:5173/app.js' }, answer);
    app.session.request({ url: 'http://127.0.0.1:4317/api/messages' }, answer);
    app.preview.close();
    app.session.request({ url: 'http://localhost:5173/app.js' }, answer);
    expect(answer.mock.calls).toEqual([[{ cancel: false }], [{ cancel: true }], [{ cancel: true }]]);
  });

  it.each(['will-navigate', 'will-redirect', 'will-frame-navigate'])('should be stopped on %s out of the web', name => {
    const app = setup();
    app.openFor();
    const contents = app.views[0]!.webContents;
    const go = (url: string) => {
      const preventDefault = vi.fn();
      contents.emit(name, { url, isMainFrame: true, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    expect(go('http://localhost:5173/next')).toBe(false);
    expect(go('file:///C:/x')).toBe(true);
    expect(go('ms-calculator:')).toBe(true);
    expect(go(`${MINION}/settings`)).toBe(true);
  });
});

describe('the bar', () => {
  it('should answer nobody but itself', async () => {
    const app = setup();
    const { view, window } = await app.openAt();
    const strangers = [
      app.from(view.webContents, 'http://localhost:5173/'),
      app.fromPage(),
      app.from(window.webContents, pathToFileURL(FRAME).href, {}),
      app.from(window.webContents, 'http://localhost:5173/'),
    ];
    view.webContents.loadURL.mockClear();
    for (const event of strangers) {
      expect(await app.invoke('preview:state', event)).toBeNull();
      await app.invoke('preview:go', event, 'http://elsewhere.example');
      await app.invoke('preview:reload', event);
      await app.invoke('preview:back', event);
      expect(await app.invoke('preview:capture', event)).toBeNull();
      await app.invoke('preview:cancel', event);
      expect(await app.invoke('preview:add', event, mark)).toBeNull();
    }
    expect(view.webContents.loadURL).not.toHaveBeenCalled();
    expect(view.webContents.reload).not.toHaveBeenCalled();
    expect(view.webContents.navigationHistory.goBack).not.toHaveBeenCalled();
    expect(view.webContents.capturePage).not.toHaveBeenCalled();
    expect(app.sentMarks()).toEqual([]);
  });

  it('should keep the typed address for the project and refuse what is not an app', async () => {
    const app = setup();
    app.openFor();
    expect(await app.invoke('preview:go', app.fromBar(), 'file:///C:/x')).toBe(texts.previewBadAddress);
    expect(await app.invoke('preview:go', app.fromBar(), 'localhost:4317')).toBe(texts.previewOwnAddress);
    expect(app.stored.size).toBe(0);
    expect(await app.invoke('preview:go', app.fromBar(), 'localhost:5173')).toBeNull();
    expect(app.stored.get(`${MINION}/p1`)).toBe('http://localhost:5173/');
    expect(await app.invoke('preview:state', app.fromBar())).toEqual({ address: 'http://localhost:5173/', canMark: true, canGoBack: false, problem: null, hint: `${texts.previewAbout} ${texts.previewPress}` });
  });

  it('should ask for an address, and say which one is being opened', async () => {
    const app = setup();
    app.openFor();
    expect(await app.invoke('preview:state', app.fromBar())).toMatchObject({ canMark: false, hint: texts.previewTypeAddress });

    const { webContents } = app.views[0]!;
    // A dev server that still builds: no page yet.
    webContents.loadURL.mockImplementation(async url => void (webContents.url = url));
    await app.invoke('preview:go', app.fromBar(), 'localhost:5173/?key=1');
    expect(await app.invoke('preview:state', app.fromBar())).toMatchObject({ canMark: false, hint: texts.previewOpening('http://localhost:5173/') });
    expect(await app.invoke('preview:capture', app.fromBar())).toBeNull();

    // Such as a refused download: nothing new arrives.
    webContents.emit('did-stop-loading');
    expect(await app.invoke('preview:state', app.fromBar())).toMatchObject({ canMark: true });
  });

  it('should bring the page back when an address is refused while marking', async () => {
    const app = setup();
    const { view } = await app.openAt();
    await app.invoke('preview:capture', app.fromBar());
    expect(await app.invoke('preview:go', app.fromBar(), 'foo bar')).toBe(texts.previewBadAddress);
    expect(view.setVisible).toHaveBeenLastCalledWith(true);
  });

  it('should keep the reload and zoom keys of a Mac’s menu away from itself', async () => {
    const app = setup();
    const { view, window } = await app.openAt();
    const press = (contents: Contents, key: string, held: object = { meta: true }) => {
      const preventDefault = vi.fn();
      contents.emit('before-input-event', { preventDefault }, { type: 'keyDown', key, control: false, meta: false, alt: false, ...held });
      return preventDefault.mock.calls.length > 0;
    };
    expect(press(window.webContents, 'r')).toBe(true);
    expect(press(view.webContents, 'R', { control: true })).toBe(true);
    expect(press(window.webContents, 'F5', {})).toBe(true);
    expect(view.webContents.reload).toHaveBeenCalledTimes(3);
    expect(press(window.webContents, '=')).toBe(true);
    // The app may be zoomed, and what is typed stays typing.
    expect(press(view.webContents, '=')).toBe(false);
    expect(press(window.webContents, 'r', {})).toBe(false);
    expect(press(window.webContents, 'c')).toBe(false);

    await app.invoke('preview:capture', app.fromBar());
    expect(press(window.webContents, 'r')).toBe(true);
    expect(view.webContents.reload).toHaveBeenCalledTimes(3);
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
  });

  it('should say when the app does not answer, and try the same address again', async () => {
    const app = setup({ isRemote: true });
    const { view } = await app.openAt('localhost:5173');
    view.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://localhost:5173/', true);
    expect(await app.invoke('preview:state', app.fromBar())).toMatchObject({ canMark: false, problem: expect.stringContaining('ERR_CONNECTION_REFUSED'), hint: `${texts.previewRemote} ${texts.previewTypeAddress}` });
    expect(await app.invoke('preview:capture', app.fromBar())).toBeNull();

    view.webContents.loadURL.mockClear();
    await app.invoke('preview:reload', app.fromBar());
    expect(view.webContents.loadURL).toHaveBeenCalledWith('http://localhost:5173/');
    view.webContents.emit('did-start-navigation', { url: 'http://localhost:5173/', isMainFrame: true, isSameDocument: false });
    view.webContents.emit('did-navigate');
    expect(await app.invoke('preview:state', app.fromBar())).toMatchObject({ canMark: true, problem: null });
  });
});

it('should go back only where there is a page before this one', async () => {
  const app = setup();
  const { view } = await app.openAt();
  const { navigationHistory } = view.webContents;
  await app.invoke('preview:back', app.fromBar());
  expect(navigationHistory.goBack).not.toHaveBeenCalled();

  navigationHistory.canGoBack.mockReturnValue(true);
  expect(await app.invoke('preview:state', app.fromBar())).toMatchObject({ canGoBack: true });
  await app.invoke('preview:back', app.fromBar());
  expect(navigationHistory.goBack).toHaveBeenCalledOnce();
});

describe('marking', () => {
  const taken = async (app: ReturnType<typeof setup>, adding: Promise<string | null>, ok = true, event = app.fromPage()) => {
    app.invoke('page:mark-taken', event, app.sentMarks().at(-1)![1], ok);
    return adding;
  };

  it('should hand the marked picture and the note to MINION’s page, and nothing else', async () => {
    const app = setup();
    app.openFor('p1', 'role:designer');
    const { view, add, window } = await app.openAt();
    expect(await app.invoke('preview:capture', app.fromBar())).toBe('data:image/png;base64,800x600');
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    // The page moving on doesn't change what was captured.
    view.webContents.url = 'http://localhost:5173/elsewhere';

    const adding = add(mark);
    expect(app.sentMarks()).toEqual([
      [
        'page:mark',
        expect.any(Number),
        {
          projectId: 'p1',
          to: 'lead',
          text: 'Make this blue\n(The spot ringed in the picture is 62% from the left and 18% from the top of http://localhost:5173/settings)',
          picture: 'AAAA',
        },
      ],
    ]);
    expect(app.sentMarks()[0]![2]).toMatchObject({ to: 'lead' });
    expect(await taken(app, adding)).toBeNull();
    expect(view.setVisible).toHaveBeenLastCalledWith(true);
    expect(app.bringUp).toHaveBeenLastCalledWith(expect.objectContaining({ webContents: app.page }));
    expect(window.destroyed).toBe(false);
  });

  it('should send the mark to the chat it was opened from', async () => {
    const app = setup();
    app.openFor('p1', 'role:designer');
    await app.invoke('preview:go', app.fromBar(), 'localhost:5173');
    await app.invoke('preview:capture', app.fromBar());
    const adding = app.invoke('preview:add', app.fromBar(), { ...mark, note: '' }) as Promise<string | null>;
    expect(app.sentMarks()[0]![2]).toMatchObject({ to: 'role:designer', text: expect.stringMatching(/^\(The spot/) });
    await taken(app, adding);
  });

  it('should scale a large screenshot down', async () => {
    const app = setup();
    const { view } = await app.openAt();
    view.webContents.capturePage.mockResolvedValue(image(3840, 2000));
    expect(await app.invoke('preview:capture', app.fromBar())).toBe('data:image/png;base64,2576x2000');
  });

  it('should send nothing without a captured picture, a real one and a place on it', async () => {
    const app = setup();
    const { add } = await app.openAt();
    expect(await add(mark)).toBe(texts.previewMarkAgain);
    await app.invoke('preview:capture', app.fromBar());
    for (const wrong of [{ ...mark, picture: 'data:text/html,x' }, { ...mark, x: 2 }, { ...mark, y: 'top' }, {}]) {
      expect(await add(wrong)).toBe(texts.previewMarkAgain);
    }
    await app.invoke('preview:cancel', app.fromBar());
    expect(await add(mark)).toBe(texts.previewMarkAgain);
    expect(app.sentMarks()).toEqual([]);
  });

  it('should send nothing to another MINION than the one that asked', async () => {
    const app = setup();
    const { add } = await app.openAt();
    await app.invoke('preview:capture', app.fromBar());
    app.setMinion({ window: { webContents: app.page } as unknown as Minion['window'], origin: 'https://other.example', isRemote: true });
    expect(await add(mark)).toBe(texts.previewElsewhere);
    app.setMinion(null);
    expect(await add(mark)).toBe(texts.previewElsewhere);
    expect(app.sentMarks()).toEqual([]);
  });

  it('should keep the mark when the page did not take it, or says nothing', async () => {
    const app = setup();
    const { add, view } = await app.openAt();
    await app.invoke('preview:capture', app.fromBar());

    const refused = add(mark);
    expect(await add(mark)).toBe(texts.busy);
    // Only the page of MINION can say that it has it.
    app.invoke('page:mark-taken', app.from(view.webContents, 'http://localhost:5173/'), app.sentMarks()[0]![1], true);
    expect(app.bringUp).not.toHaveBeenCalled();
    expect(await taken(app, refused, false)).toBe(texts.previewNotTaken);
    // Where the reason is.
    expect(app.bringUp).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    const silent = add(mark);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await silent).toBe(texts.previewNotTaken);
    expect(app.bringUp).toHaveBeenCalledTimes(1);
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
  });
});
