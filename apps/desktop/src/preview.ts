import { pathToFileURL } from 'node:url';
import { agentAddressSchema, idSchema, SHRUNK_PICTURE_SIDE, taskIdOf, type AgentAddress, type Id, type PreviewMark } from '@orc/contracts';
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, NativeImage, WebContents, WebContentsView } from 'electron';
import type { PreviewAddresses } from './previewAddresses.ts';
import { isMinionAddress, mayNavigate, mayRequest, parsePreviewAddress, shownAddress } from './previewRules.ts';
import { askingPage, isTopOf, type Minion } from './senders.ts';
import { texts } from './texts.ts';

export type { Minion };

/** Without "persist:", so what the previewed app stores ends with this app and never meets MINION's cookies. */
const PARTITION = 'preview';
/** The height of MINION's bar above the page. Keep in sync with `header` in preview/preview.css. */
const BAR_HEIGHT = 84;
/** How long the page of MINION has to say that it took a mark. */
const TAKE_TIMEOUT_MS = 10_000;
/** A screenshot of a large window as PNG stays far below this. */
const MAX_PICTURE_CHARS = 40 * 1024 * 1024;
const MAX_NOTE_CHARS = 4_000;
const PNG_URL = 'data:image/png;base64,';
/** A load that another one replaced. */
const ABORTED = -3;
/** With Ctrl or Command, these change the zoom. */
const ZOOM_KEYS = new Set(['+', '=', '-', '_', '0']);

export interface PreviewParts {
  electron: Pick<typeof import('electron'), 'BrowserWindow' | 'WebContentsView' | 'ipcMain' | 'session'>;
  /** Null while there is no page of MINION to work with. */
  minion(): Minion | null;
  bringUp(window: BrowserWindow): void;
  /** MINION's own file that draws the bar and the marking, and the only one its preload works for. */
  frame: { file: string; preload: string };
  addresses: PreviewAddresses;
  icon(): NativeImage;
  takeTimeoutMs?: number;
}

export interface Preview {
  /** When the window of MINION shows something else, the preview belongs to nobody. */
  close(): void;
}

interface Opened {
  window: BrowserWindow;
  view: WebContentsView;
  /** The view's page, kept here: Electron takes it off the view once it is destroyed. */
  page: WebContents;
  projectId: Id;
  to: AgentAddress;
  /** The MINION that asked for it, and the only one that gets its marks. */
  origin: string;
  isRemote: boolean;
  /** The address last asked for, shown while it can't be. */
  asked: string;
  /** The address on its way, until its page is there. */
  opening: string | null;
  problem: string | null;
  /** The page as it was captured, while the owner marks it. */
  shot: { address: string } | null;
}

/** What the bar shows. */
interface PreviewState {
  address: string;
  canMark: boolean;
  problem: string | null;
  /** What is going on and what to do next, while there is no problem. */
  hint: string;
}

interface Added {
  picture?: unknown;
  note?: unknown;
  x?: unknown;
  y?: unknown;
}

const isShare = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;

const hintOf = ({ opening, isRemote }: Opened, isThere: boolean): string => {
  if (opening !== null) return texts.previewOpening(shownAddress(opening));
  const about = isRemote ? texts.previewRemote : isThere ? texts.previewAbout : null;
  return [about, isThere ? texts.previewPress : texts.previewTypeAddress].filter(Boolean).join(' ');
};

/**
 * The preview window: the owner's app, which is not trusted, under a bar of MINION's own. The owner
 * marks a picture of the page, never the page itself, so the page can neither place a mark nor
 * read the note. What is marked goes into the message box, and only the owner sends it from there.
 */
export const createPreview = ({ electron, minion, bringUp, frame, addresses, icon, takeTimeoutMs = TAKE_TIMEOUT_MS }: PreviewParts): Preview => {
  const frameUrl = pathToFileURL(frame.file).href;
  let opened: Opened | null = null;
  let isGuarded = false;
  let taking: { id: number; answer(taken: boolean | null): void } | null = null;
  let marks = 0;

  const keyOf = ({ origin, projectId }: Pick<Opened, 'origin' | 'projectId'>) => `${origin}/${projectId}`;

  /** For the whole partition, once: nothing is allowed, nothing is saved, and nothing leaves a closed preview. */
  const guardSession = () => {
    if (isGuarded) return;
    isGuarded = true;
    const own = electron.session.fromPartition(PARTITION);
    own.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    own.setPermissionCheckHandler(() => false);
    own.setDevicePermissionHandler(() => false);
    own.on('will-download', event => event.preventDefault());
    own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !opened || !mayRequest(details.url, opened.origin) }));
  };

  const state = (current: Opened): PreviewState => {
    const url = current.page.getURL();
    const isThere = current.opening === null && current.problem === null && /^https?:/i.test(url);
    return {
      address: current.problem ? current.asked : url || current.asked,
      canMark: isThere,
      problem: current.problem,
      hint: hintOf(current, isThere),
    };
  };

  const push = (current: Opened) => {
    if (!current.window.isDestroyed() && !current.page.isDestroyed()) current.window.webContents.send('preview:changed', state(current));
  };

  const load = (current: Opened, address: string) => {
    current.asked = address;
    current.opening = address;
    push(current);
    // What fails is reported by `did-fail-load`.
    current.page.loadURL(address).catch(() => {});
  };

  /** Shows the live page again and forgets the picture of it. */
  const showPage = (current: Opened) => {
    current.shot = null;
    current.view.setVisible(true);
  };

  const reload = (current: Opened) => {
    showPage(current);
    // A page that failed to load is asked for again.
    if (current.problem) load(current, current.asked);
    else current.page.reload();
  };

  /**
   * A Mac keeps the app's menu on every window. Left to it, these keys would reload the bar instead
   * of the app, or zoom the bar past the height that the page is laid out under.
   */
  const takeKeys = (current: Opened, contents: WebContents, isBar: boolean) => {
    contents.on('before-input-event', (event, { type, key, control, meta, alt }) => {
      const isShortcut = (control || meta) && !alt;
      if (type !== 'keyDown' || (!isShortcut && key !== 'F5')) return;
      if (key === 'F5' || key.toLowerCase() === 'r') {
        event.preventDefault();
        // Not while marking, which would lose the picture.
        if (!current.shot) reload(current);
      } else if (isBar && ZOOM_KEYS.has(key)) {
        event.preventDefault();
      }
    });
  };

  const guardPage = (current: Opened) => {
    const contents = current.page;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const stay = (event: { preventDefault(): void }, url: string, isMainFrame: boolean) => {
      if (!mayNavigate(url, isMainFrame, current.origin)) event.preventDefault();
    };
    contents.on('will-navigate', event => stay(event, event.url, true));
    contents.on('will-redirect', event => stay(event, event.url, event.isMainFrame));
    contents.on('will-frame-navigate', event => stay(event, event.url, event.isMainFrame));
    // A page must not keep the owner from leaving it.
    contents.on('will-prevent-unload', event => event.preventDefault());
    // Without this Electron hands the first certificate of this computer to any page that asks.
    contents.on('select-client-certificate', (event, _url, _list, choose) => {
      event.preventDefault();
      (choose as () => void)();
    });
    contents.on('select-bluetooth-device', (event, _devices, choose) => {
      event.preventDefault();
      choose('');
    });
    contents.on('did-start-navigation', event => {
      if (!event.isMainFrame || event.isSameDocument) return;
      current.opening = event.url;
      current.problem = null;
      push(current);
    });
    contents.on('did-fail-load', (_event, code, name, url, isMainFrame) => {
      if (!isMainFrame || code === ABORTED) return;
      current.opening = null;
      current.problem = texts.previewLoadFailed(shownAddress(url), name);
      push(current);
    });
    const arrived = () => {
      current.opening = null;
      push(current);
    };
    contents.on('did-navigate', arrived);
    // What ends without a new page, such as a refused download, only stops.
    contents.on('did-stop-loading', arrived);
    contents.on('did-navigate-in-page', () => push(current));
    contents.on('did-finish-load', () => push(current));
    // The page closed itself.
    contents.on('destroyed', () => {
      if (!current.window.isDestroyed()) current.window.close();
    });
  };

  const create = (projectId: Id, to: AgentAddress, { origin, isRemote }: Minion): void => {
    guardSession();
    const window = new electron.BrowserWindow({
      width: 1200,
      height: 850,
      minWidth: 480,
      minHeight: 420,
      title: texts.previewTitle,
      icon: icon(),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: frame.preload },
    });
    const view = new electron.WebContentsView({
      // No preload: the page gets nothing from this app.
      webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, navigateOnDragDrop: false, safeDialogs: true },
    });
    const current: Opened = { window, view, page: view.webContents, projectId, to, origin, isRemote, asked: '', opening: null, problem: null, shot: null };
    opened = current;

    window.removeMenu();
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    // Also after a reload of the bar, which forgets that the page was hidden for marking.
    window.webContents.on('did-finish-load', () => {
      showPage(current);
      push(current);
    });
    guardPage(current);
    takeKeys(current, window.webContents, true);
    takeKeys(current, view.webContents, false);

    window.contentView.addChildView(view);
    const layout = () => {
      const { width, height } = window.getContentBounds();
      view.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) });
    };
    layout();
    window.on('resize', layout);
    window.on('closed', () => {
      if (opened === current) opened = null;
      // Electron keeps a view's page alive after its window.
      if (!current.page.isDestroyed()) current.page.close();
    });
    void window.loadFile(frame.file);
    const saved = addresses.get(keyOf(current));
    if (saved && !isMinionAddress(saved, origin)) load(current, saved);
  };

  const close = () => {
    const current = opened;
    opened = null;
    if (current && !current.window.isDestroyed()) current.window.close();
  };

  /** The open preview, if the sender is its bar. */
  const askingBar = (event: IpcMainInvokeEvent): Opened | null => {
    if (!opened || !isTopOf(event, opened.window.webContents)) return null;
    return event.senderFrame!.url === frameUrl ? opened : null;
  };

  /** Puts a mark into the message box of MINION's page, and says whether it arrived. Null when the page says nothing. */
  const deliver = (page: WebContents, mark: PreviewMark): Promise<boolean | null> =>
    new Promise(resolve => {
      const id = ++marks;
      const answer = (taken: boolean | null) => {
        clearTimeout(tooLong);
        taking = null;
        resolve(taken);
      };
      const tooLong = setTimeout(() => answer(null), takeTimeoutMs);
      taking = { id, answer };
      page.send('page:mark', id, mark);
    });

  const add = async (current: Opened, { picture, note, x, y }: Added): Promise<string | null> => {
    const isPicture = typeof picture === 'string' && picture.startsWith(PNG_URL) && picture.length <= MAX_PICTURE_CHARS;
    if (!current.shot || !isPicture || !isShare(x) || !isShare(y)) return texts.previewMarkAgain;
    const found = minion();
    if (!found || found.origin !== current.origin) return texts.previewElsewhere;
    if (taking) return texts.busy;
    const written = typeof note === 'string' ? note.trim().slice(0, MAX_NOTE_CHARS) : '';
    const text = texts.markText(written, Math.round(x * 100), Math.round(y * 100), current.shot.address);
    const mark: PreviewMark = { projectId: current.projectId, to: current.to, text, picture: picture.slice(PNG_URL.length) };
    const taken = await deliver(found.window.webContents, mark);
    if (!taken) {
      // It says why in a message that soon goes away.
      if (taken === false) bringUp(found.window);
      return texts.previewNotTaken;
    }
    // Closed while it was on its way.
    if (opened !== current) return null;
    showPage(current);
    bringUp(found.window);
    return null;
  };

  electron.ipcMain.handle('page:preview', (event, projectId: unknown, to: unknown) => {
    const found = askingPage(event, minion());
    const project = idSchema.safeParse(projectId);
    const recipient = agentAddressSchema.safeParse(to);
    // A worker's chat ends with its task, so marks go to the Manager or a role.
    if (!found || !project.success || !recipient.success || taskIdOf(recipient.data) !== null) return;
    if (opened && opened.origin === found.origin && opened.projectId === project.data) {
      opened.to = recipient.data;
      return bringUp(opened.window);
    }
    close();
    create(project.data, recipient.data, found);
  });

  electron.ipcMain.on('page:mark-taken', (event, id: unknown, taken: unknown) => {
    if (askingPage(event, minion()) && taking?.id === id) taking?.answer(taken === true);
  });

  electron.ipcMain.handle('preview:state', event => {
    const current = askingBar(event);
    return current && state(current);
  });

  electron.ipcMain.handle('preview:go', (event, typed: unknown) => {
    const current = askingBar(event);
    if (!current) return null;
    // The bar has left its marking by now, also for an address that is refused.
    showPage(current);
    const address = parsePreviewAddress(String(typed));
    if (!address) return texts.previewBadAddress;
    if (isMinionAddress(address, current.origin)) return texts.previewOwnAddress;
    addresses.set(keyOf(current), address);
    load(current, address);
    return null;
  });

  electron.ipcMain.handle('preview:reload', event => {
    const current = askingBar(event);
    if (current) reload(current);
  });

  electron.ipcMain.handle('preview:capture', async event => {
    const current = askingBar(event);
    if (!current || !state(current).canMark) return null;
    const address = shownAddress(current.page.getURL());
    let image = await current.page.capturePage();
    if (opened !== current || image.isEmpty()) return null;
    const { width, height } = image.getSize();
    if (Math.max(width, height) > SHRUNK_PICTURE_SIDE) image = image.resize(width > height ? { width: SHRUNK_PICTURE_SIDE } : { height: SHRUNK_PICTURE_SIDE });
    current.shot = { address };
    current.view.setVisible(false);
    return image.toDataURL();
  });

  electron.ipcMain.handle('preview:cancel', event => {
    const current = askingBar(event);
    if (current) showPage(current);
  });

  electron.ipcMain.handle('preview:add', (event, mark: unknown) => {
    const current = askingBar(event);
    return current && add(current, (mark ?? {}) as Added);
  });

  return { close };
};
