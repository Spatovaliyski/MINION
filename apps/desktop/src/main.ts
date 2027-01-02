import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_NAME, APP_REPOSITORY } from '@orc/contracts';
import { app, autoUpdater as systemUpdater, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, session, shell, Tray, WebContentsView, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type MessageBoxOptions } from 'electron';
import { autoUpdater } from 'electron-updater';
import { isWebLink, isWithin, parseAddress } from './address.ts';
import { readChoice, writeChoice, type Choice } from './choice.ts';
import { createCheckAnswers } from './checkAnswers.ts';
import { DaemonError, startDaemon } from './daemonClient.ts';
import { localDaemon } from './localDaemon.ts';
import { createLook, OWN_PROCESS_FRAMES } from './look.ts';
import { createFolderPicker } from './folderPicker.ts';
import { createNotices } from './notices.ts';
import { createPageMenu, type Question } from './pageMenu.ts';
import { createPreview, type Preview } from './preview.ts';
import { previewAddresses } from './previewAddresses.ts';
import { createQuitQuestion } from './quitQuestion.ts';
import { createQuitting, isAnyoneWorking } from './quitting.ts';
import { createRetry } from './retry.ts';
import { texts } from './texts.ts';
import { keepsRoom, overlayOf, titleBarOf } from './titleBar.ts';
import { trayIcon } from './trayIcon.ts';
import { hasUnsaved } from './unsaved.ts';
import { createWatch } from './watch.ts';
import { createUpdates, type CheckResult, type RelaunchAnswer, type Updates } from './updates.ts';

/** Written in by scripts/build.mjs. */
declare const IS_MAC_SIGNED: boolean;

/** Passed by the system when the app is started at sign-in: then it waits in the tray. */
const HIDDEN = '--hidden';
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'notifications', 'fullscreen']);
/** A load that another one replaced. */
const ABORTED = -3;
/**
 * Windows shows notifications under this id. The installer puts the same one on the Start menu
 * shortcut, from `appId` in electron-builder.yml.
 */
const APP_ID = 'app.minion.desktop';
/** How Windows starts or finds the app when a notification is pressed later. Without it, each run has another one. */
const TOAST_ACTIVATOR = '{7C1E5B0A-3F64-4D0E-9B7A-2A9C4E6D8F31}';

/** The daemon, the page, the Node that runs them and the icon: see scripts/build.mjs. */
const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'stage');
const node = path.join(resources, 'node', existsSync(path.join(resources, 'node', 'node.exe')) ? 'node.exe' : 'node');
const entry = path.join(resources, 'apps', 'daemon', 'src', 'index.mjs');
const connectPage = path.join(__dirname, 'connect.html');
const startingPage = path.join(__dirname, 'starting.html');

let window: BrowserWindow | null = null;
/** The window's title area belongs to the page. Not so for another computer's older MINION. */
let hasOwnTitle = false;
let connectWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let preview: Preview | null = null;
/** Null unpackaged, where there is nothing an installer could replace. */
let updates: Updates | null = null;
/** Kept, because Electron drops the press of a notification that nobody holds. */
let updateNotice: Notification | null = null;
let choice: Choice | null = null;
/** The owner never chose this computer: the first start just began here. */
let isByDefault = false;
/** The site the window may stay on. Null while there is no page to show. */
let origin: string | null = null;
/** Why the chosen page isn't there, for the connect window. */
let problem: string | null = null;
let isLoaded = false;
/** Something is being opened. Another request would cross it. */
let isBusy = false;
let isReady = false;
/** The window was asked for while there was none to give yet. */
let isWanted = false;
let quitting = false;
/** The app itself puts another page into the window. Whether that is fine was asked before. */
let isReplacing = false;

app.commandLine.appendSwitch('disable-features', OWN_PROCESS_FRAMES);
const look = createLook({ BrowserWindow, session });
const watch = createWatch({ BrowserWindow, session });
/** An app opened from the Finder has a very short PATH, so the daemon has to ask the owner's shell. */
const daemonEnv = (): NodeJS.ProcessEnv => (isMac() && app.isPackaged ? { ...process.env, ORC_ASK_SHELL: '1' } : process.env);
const local = localDaemon(
  onCrash => startDaemon({ node, entry, env: daemonEnv(), onCrash, onLook: wanted => look(wanted), onWatch: watch, onNewer: version => updates?.hear(version) }),
  details => {
    dialog.showErrorBox(texts.stoppedTitle, details);
    app.quit();
  },
);

const choiceFile = () => path.join(app.getPath('userData'), 'choice.json');
const icon = () => nativeImage.createFromPath(path.join(resources, 'icon.png'));

/** On a Mac this is where the dock is. Elsewhere there is none. */
const isMac = () => app.dock !== undefined;

const bringUp = (shown: BrowserWindow) => {
  if (shown.isMinimized()) shown.restore();
  shown.show();
  shown.focus();
};

const show = () => {
  if (connectWindow) return bringUp(connectWindow);
  // It can be visible before its page is there, while MINION starts.
  if (window && (isLoaded || window.isVisible())) return bringUp(window);
  // Still opening: it comes up when that is done.
  if (!isReady || isBusy) {
    isWanted = true;
    return;
  }
  // Nothing to show yet, or not any more: try again.
  void openCurrent(true);
};

const openOutside = (url: string) => {
  if (isWebLink(url)) void shell.openExternal(url);
};

const hidePage = () => {
  const shown = window;
  if (!shown) return;
  // Hiding a full-screen window leaves a black screen behind on a Mac.
  if (!shown.isFullScreen()) return shown.hide();
  shown.once('leave-full-screen', () => shown.hide());
  shown.setFullScreen(false);
};

const unsavedBox = { type: 'warning' as const, message: texts.unsavedQuestion, detail: texts.unsavedDetail, buttons: [texts.leave, texts.keepEditing], defaultId: 1, cancelId: 1, noLink: true };

let leaving: Promise<boolean> | null = null;
/** Asks the owner before something that isn't saved is lost. To be called while it can still be saved, so before the daemon stops. */
const mayLeave = (): Promise<boolean> => {
  const work = async () => {
    const shown = window;
    if (!shown || !isLoaded || !(await hasUnsaved(shown.webContents)) || shown.isDestroyed()) return true;
    bringUp(shown);
    return (await dialog.showMessageBox(shown, unsavedBox)).response === 0;
  };
  leaving ??= work().finally(() => {
    leaving = null;
  });
  return leaving;
};

const pageWindow = (ownTitle: boolean): BrowserWindow => {
  if (window && ownTitle === hasOwnTitle) return window;
  // A window's title bar can't be changed, so the other kind takes its place.
  const bounds = window?.getBounds();
  window?.destroy();
  hasOwnTitle = ownTitle;
  const created = new BrowserWindow({
    width: 1360,
    height: 880,
    ...bounds,
    minWidth: 380,
    minHeight: 500,
    title: APP_NAME,
    icon: icon(),
    show: false,
    // $color-surface of apps/web. Without it the window is white until its page is drawn.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#131315' : '#ffffff',
    // A window with a title bar shows the app's menu under it: the way back from an older MINION.
    ...(ownTitle && titleBarOf(isMac(), nativeTheme.shouldUseDarkColors)),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'pagePreload.cjs') },
  });
  window = created;
  const contents = created.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  const stay = (event: { preventDefault(): void }, url: string) => {
    if (origin && isWithin(url, origin)) return;
    event.preventDefault();
    openOutside(url);
  };
  contents.on('will-navigate', event => stay(event, event.url));
  contents.on('will-redirect', event => stay(event, event.url));
  contents.on('did-fail-load', (_event, code, name, url, isMainFrame) => {
    if (!isMainFrame || code === ABORTED) return;
    isLoaded = false;
    // While opening, whoever asked for the page says what happened.
    if (isBusy) return;
    problem = texts.loadFailed(new URL(url).origin, code, name);
    hidePage();
    openConnect();
  });
  // Here only a reload is left to ask about. Without an answer Electron would keep the page and say nothing.
  contents.on('will-prevent-unload', event => {
    if (quitting || isReplacing || dialog.showMessageBoxSync(created, unsavedBox) === 0) event.preventDefault();
  });
  // Windows then ends the app without asking it first.
  created.on('query-session-end', () => quits.systemEnds());
  // Closing only hides it: the agents go on, and the tray brings the window back.
  created.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    hidePage();
  });
  created.on('closed', () => {
    if (window === created) window = null;
  });
  return created;
};

/** Loads a page, and says why it couldn't. Null when it is there. */
const load = async (url: string, visible: boolean, ownTitle: boolean): Promise<string | null> => {
  origin = new URL(url).origin;
  const shown = pageWindow(ownTitle);
  isReplacing = true;
  try {
    await shown.loadURL(url);
  } catch (error) {
    const { errno = 0, code = '' } = error as { errno?: number; code?: string };
    if (errno !== ABORTED) {
      isLoaded = false;
      // Full screen stays: the page before it comes back into this window.
      if (!shown.isFullScreen()) shown.hide();
      return texts.loadFailed(origin, errno, code);
    }
  } finally {
    isReplacing = false;
  }
  isLoaded = true;
  if (visible) bringUp(shown);
  return null;
};

const display = async (target: Choice, visible: boolean, startUrl?: string): Promise<string | null> => {
  if (target.mode === 'remote') {
    const ownTitle = await keepsRoom((url, init) => session.defaultSession.fetch(url, init), target.origin);
    return load(startUrl ?? `${target.origin}/`, visible, ownTitle);
  }
  try {
    const daemon = await local.get();
    // The page here is the same build as this app.
    return await load(await daemon.newLink(), visible, true);
  } catch (error) {
    return texts.startFailed(error instanceof DaemonError ? error.reason : 'other', (error as Error).message);
  }
};

// Notifications come from the page. So another computer that can't be reached yet, as right after a
// sign-in, is tried again also while nobody asks for the window.
const retry = createRetry(() => {
  // Somebody is choosing or opening right now.
  if (isBusy || connectWindow) return retry.later();
  if (!isLoaded && choice?.mode === 'remote') void openCurrent(false);
});

/** Something to look at while MINION starts here, which takes seconds after an installation. */
const showStarting = async (): Promise<void> => {
  origin = null;
  isLoaded = false;
  const shown = pageWindow(true);
  // Without it there is only no window yet.
  await shown.loadFile(startingPage).catch(() => {});
  if (!quitting) bringUp(shown);
};

/** Shows what was chosen before. The first start is on this computer, and the page offers to connect to another one. */
const openCurrent = async (visible: boolean): Promise<void> => {
  const target: Choice = choice ?? { mode: 'local' };
  isBusy = true;
  isWanted ||= visible;
  if (visible && target.mode === 'local') await showStarting();
  const failure = await display(target, false);
  isBusy = false;
  // Ending while it opened: what failed then is of no interest.
  if (quitting) return;
  if (!choice && !failure) {
    isByDefault = true;
    choice = target;
    writeChoice(choiceFile(), target);
    refreshMenus();
  }
  passOnUpdate();
  problem = failure;
  if (failure && target.mode === 'remote') retry.later();
  else retry.stop();
  const wanted = isWanted;
  isWanted = false;
  // Started at sign-in, the network may not be up yet: nothing comes up that wasn't asked for.
  if (!wanted) return;
  if (failure) {
    hidePage();
    openConnect();
  } else if (window && !window.isVisible()) bringUp(window);
};

const openConnect = (): void => {
  if (connectWindow) {
    // So that it reads the newest problem.
    connectWindow.webContents.reload();
    return bringUp(connectWindow);
  }
  connectWindow = new BrowserWindow({
    width: 520,
    height: 560,
    title: texts.connectTitle,
    icon: icon(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  connectWindow.removeMenu();
  connectWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  connectWindow.webContents.on('will-navigate', event => event.preventDefault());
  connectWindow.on('closed', () => {
    connectWindow = null;
    // Closed without a first choice: there is nothing to run.
    if (!choice && !quitting) app.quit();
  });
  void connectWindow.loadFile(connectPage);
};

const mayStopAgents = async (): Promise<boolean> => {
  const options = { type: 'warning' as const, message: texts.stopQuestion, detail: texts.stopDetail, buttons: [texts.stopAndConnect, texts.cancel], defaultId: 1, cancelId: 1 };
  const asked = connectWindow ?? window;
  const { response } = await (asked ? dialog.showMessageBox(asked, options) : dialog.showMessageBox(options));
  return response === 0;
};

/** On the first start MINION runs here only because it had to begin somewhere, so there is nothing to ask about. */
const isNothingLost = async (): Promise<boolean> => isByDefault && (await local.working().then(now => !isAnyoneWorking(now), () => false));

/** Changes what the window shows. The choice is kept, and the agents here stopped, only once it works. */
const choose = async (next: Choice, startUrl?: string): Promise<string | null> => {
  if (isBusy) return texts.busy;
  isBusy = true;
  const wasVisible = window?.isVisible() ?? false;
  try {
    if (!(await mayLeave())) return null;
    if (next.mode === 'remote' && local.isActive() && !(await isNothingLost()) && !(await mayStopAgents())) return null;
    const failure = await display(next, true, startUrl);
    if (quitting) return null;
    if (failure) {
      // Back to what worked, and behind the message again if it was there.
      if (choice && !(await display(choice, false)) && wasVisible) {
        window?.showInactive();
        connectWindow?.focus();
      }
      return failure;
    }
    choice = next;
    isByDefault = false;
    problem = null;
    writeChoice(choiceFile(), next);
    refreshMenus();
    // It was opened for the MINION that was shown before.
    preview?.close();
    // The page is there first, so there is no moment without a window.
    connectWindow?.close();
    if (next.mode === 'remote') await local.stop();
    return null;
  } finally {
    isBusy = false;
    isWanted = false;
    passOnUpdate();
  }
};

/** The page can't ask for it while it is still being opened. */
const passOnUpdate = () => {
  if (updates) minionPage()?.window.webContents.send('page:update', updates.state());
};

const chooseFromMenu = async (next: Choice) => {
  const failure = await choose(next);
  if (!failure) return;
  problem = failure;
  openConnect();
};

/** Only our own file, in its own window, may ask. */
const fromConnectPage = (event: IpcMainInvokeEvent): boolean => event.sender === connectWindow?.webContents && event.senderFrame?.url === pathToFileURL(connectPage).href;

const listen = () => {
  ipcMain.handle('connect:state', event => (fromConnectPage(event) ? { address: choice?.mode === 'remote' ? choice.origin : '', message: problem } : null));
  ipcMain.handle('connect:local', event => (fromConnectPage(event) ? choose({ mode: 'local' }) : null));
  ipcMain.handle('connect:remote', (event, text: unknown) => {
    if (!fromConnectPage(event)) return null;
    const address = parseAddress(String(text));
    if (!address) return texts.badAddress;
    return choose({ mode: 'remote', origin: address.origin }, address.startUrl);
  });
};

/** Null unpackaged, where it would register Electron itself. */
const startsAtSignIn = (): boolean | null => (app.isPackaged ? app.getLoginItemSettings({ args: [HIDDEN] }).openAtLogin : null);

const setStartsAtSignIn = (openAtLogin: boolean) => {
  app.setLoginItemSettings({ openAtLogin, args: [HIDDEN] });
  refreshMenus();
};

/** Its own link each time: the code in it works once. */
const openInBrowser = async () => {
  try {
    const daemon = await local.get();
    openOutside(await daemon.newLink());
  } catch (error) {
    dialog.showErrorBox(texts.stoppedTitle, (error as Error).message);
  }
};

const updateLabel = (): string => {
  const update = updates?.state();
  if (!update || update.step === 'none') return texts.checkForUpdate;
  const labels = { available: texts.updateAvailable, ready: texts.updateReady, waiting: texts.updateWaiting };
  return labels[update.step](update.version);
};

const menuItems = (): MenuItemConstructorOptions[] => [
  // Not while the window shows another computer: getting a link would start the agents here.
  { label: texts.openInBrowser, visible: choice?.mode === 'local', click: () => void openInBrowser() },
  { label: texts.connect, click: openConnect },
  { label: texts.useThisComputer, visible: choice?.mode === 'remote', click: () => void chooseFromMenu({ mode: 'local' }) },
  {
    label: texts.atSignIn,
    type: 'checkbox',
    visible: startsAtSignIn() !== null,
    checked: startsAtSignIn() ?? false,
    click: item => setStartsAtSignIn(item.checked),
  },
  { label: updateLabel(), visible: updates !== null, click: () => void updates?.check() },
  { type: 'separator' },
  // A Mac has this key only through the menu item.
  { label: choice?.mode === 'remote' ? texts.quit : texts.quitLocal, ...(isMac() && { accelerator: 'Command+Q' }), click: () => app.quit() },
];

/**
 * The application menu is the Mac's menu bar. Elsewhere a window without a title bar doesn't show
 * it, and it stays for its keys: reload, zoom and full screen.
 */
const refreshMenus = () => {
  const appMenu: MenuItemConstructorOptions[] = isMac() ? [{ role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, ...menuItems()] : menuItems();
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: texts.app, submenu: appMenu },
      // Without it copy and paste have no keys on a Mac.
      { role: 'editMenu' },
      { label: texts.view, submenu: [{ role: 'reload', label: texts.reload }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      ...(isMac() ? [{ label: texts.window, submenu: [{ role: 'minimize' as const }, { role: 'close' as const }] }] : []),
    ]),
  );
  tray?.setContextMenu(Menu.buildFromTemplate([{ label: texts.open, click: show }, ...menuItems()]));
};

const ask = async (asking: BrowserWindow, { message, detail, button }: Question): Promise<boolean> => {
  // noLink: Windows would otherwise turn "Cancel" into a button of its own kind, and Enter might not mean it.
  const { response } = await dialog.showMessageBox(asking, { type: 'question', message, detail, buttons: [button, texts.cancel], defaultId: 1, cancelId: 1, noLink: true });
  return response === 0;
};

/** From the tray the window may be hidden, and a dialog of a hidden window can't be seen. */
const showMessage = (options: MessageBoxOptions) => (window?.isVisible() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));

const RELAUNCH_ANSWERS: readonly RelaunchAnswer[] = ['now', 'later', 'no'];

const askRelaunch = async (): Promise<RelaunchAnswer> => {
  const { response } = await showMessage({
    type: 'question',
    message: texts.relaunchQuestion,
    detail: texts.relaunchDetail,
    buttons: [texts.relaunchNow, texts.relaunchLater, texts.notNow],
    defaultId: 1,
    cancelId: 2,
    noLink: true,
  });
  return RELAUNCH_ANSWERS[response] ?? 'no';
};

const showCheckResult = (result: CheckResult) => {
  if ('details' in result) {
    if (result.found === 'not_yet') void showMessage({ type: 'info', message: texts.updateNotYet });
    else if (result.found === 'unpublished') void showMessage({ type: 'info', message: texts.updateUnpublished });
    else void showMessage({ type: 'warning', message: texts.updateCheckFailed, detail: result.details });
  } else if (result.found === 'update') void showMessage({ type: 'info', message: texts.updateFound(result.version), detail: texts.updateFoundDetail });
  else void showMessage({ type: 'info', message: texts.updateNone(result.version) });
};

const askQuit = createQuitQuestion<BrowserWindow>({
  showMessageBox: (parent, options) => dialog.showMessageBox(parent, options),
  // As `show` does it: a page that didn't load is nothing to look at.
  current: () => connectWindow ?? (window && (isLoaded || window.isVisible()) ? window : null),
  bringUp,
  open: () => {
    const created = new BrowserWindow({ width: 520, height: 360, title: APP_NAME, icon: icon(), show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#131315' : '#ffffff' });
    created.removeMenu();
    created.on('query-session-end', () => quits.systemEnds());
    return created;
  },
  close: created => created.destroy(),
});

const quits = createQuitting({
  working: local.working,
  ask: askQuit,
  mayLeave,
  quit: () => {
    quitting = true;
    app.quit();
  },
});

const watchForUpdates = (): Updates =>
  createUpdates({
    updater: autoUpdater,
    canInstall: !isMac() || IS_MAC_SIGNED,
    system: isMac() ? systemUpdater : null,
    isWorking: async () => isAnyoneWorking(await local.working()),
    ask: askRelaunch,
    mayLeave,
    tell: createCheckAnswers({ ipcMain, minion: minionPage, bringUp, showDialog: showCheckResult }),
    prepare: async () => {
      // From here on nothing may start the daemon again.
      quitting = true;
      preview?.close();
      window?.hide();
      await local.stop();
    },
    onFailed: error => {
      dialog.showErrorBox(texts.updateFailedTitle, error.message);
      app.relaunch();
      app.quit();
    },
    openDownload: version => void shell.openExternal(`https://github.com/${APP_REPOSITORY}/releases/tag/v${version}`),
    notify: (version, canInstall) => {
      if (!Notification.isSupported()) return;
      updateNotice = new Notification({ title: texts.updateNoticeTitle(version), body: canInstall ? texts.updateNoticeReady : texts.updateNoticeAvailable });
      updateNotice.on('click', show);
      updateNotice.show();
    },
    onChange: () => {
      refreshMenus();
      passOnUpdate();
    },
  });

/** The window with MINION, while its page is there to work with. */
const minionPage = () => (window && origin && choice && isLoaded && !isBusy ? { window, origin, isRemote: choice.mode === 'remote' } : null);

const start = async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(ALLOWED_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
  choice = readChoice(choiceFile());
  listen();
  preview = createPreview({
    electron: { BrowserWindow, WebContentsView, ipcMain, session },
    minion: minionPage,
    bringUp,
    frame: { file: path.join(__dirname, 'preview.html'), preload: path.join(__dirname, 'previewPreload.cjs') },
    addresses: previewAddresses(path.join(app.getPath('userData'), 'previews.json')),
    icon,
  });
  createNotices({ ipcMain, Notification, minion: minionPage, show });
  createFolderPicker({ ipcMain, dialog, minion: minionPage });
  // Only Windows has it: a press on a notification whose object is gone, such as after a restart.
  Notification.handleActivation?.(() => show());
  if (app.isPackaged) updates = watchForUpdates();
  createPageMenu({
    ipcMain,
    minion: minionPage,
    connect: openConnect,
    useThisComputer: () => void chooseFromMenu({ mode: 'local' }),
    openInBrowser: () => void openInBrowser(),
    startsAtSignIn,
    setStartsAtSignIn,
    updates,
    quit: () => app.quit(),
    ask,
  });
  // On a Mac this comes before the system asks the app to quit.
  powerMonitor.on('shutdown', () => quits.systemEnds());
  // The window controls don't follow the system's theme by themselves.
  nativeTheme.on('updated', () => {
    if (window && hasOwnTitle && !isMac()) window.setTitleBarOverlay(overlayOf(nativeTheme.shouldUseDarkColors));
  });
  tray = new Tray(trayIcon(nativeImage, resources, isMac()));
  tray.setToolTip(APP_NAME);
  tray.on('click', show);
  refreshMenus();
  updates?.start();
  isReady = true;
  await openCurrent(!process.argv.includes(HIDDEN) && !app.getLoginItemSettings().wasOpenedAtLogin);
};

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  app.setToastActivatorCLSID?.(TOAST_ACTIVATOR);
  app.on('second-instance', show);
  app.on('activate', show);
  // The tray keeps it alive.
  app.on('window-all-closed', () => {});
  app.on('before-quit', event => {
    if (!quitting) {
      event.preventDefault();
      return void quits.want();
    }
    if (!local.isActive()) return;
    event.preventDefault();
    void local.stop().finally(() => app.quit());
  });
  void app.whenReady().then(start);
}
