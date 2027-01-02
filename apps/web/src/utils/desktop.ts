import type { DesktopBridge } from '@orc/contracts';

/** What the desktop app gives this page. Null in a browser and on a phone, where nothing of it is shown. */
export const desktopBridge = (): DesktopBridge | null => (window as Window & { minionDesktop?: DesktopBridge }).minionDesktop ?? null;

/** The preview of the owner's app over a part of this page. Null in a browser, and in an older desktop app, which has only a window for it. */
export const desktopPreview = (): Pick<DesktopBridge, 'placePreview'> | null => {
  const bridge = desktopBridge();
  return bridge && 'placePreview' in bridge ? bridge : null;
};

/** System notifications through the desktop app. Null in a browser, and in an older desktop app. */
export const desktopNotices = (): Pick<DesktopBridge, 'notify' | 'onOpen'> | null => {
  const bridge = desktopBridge();
  return bridge && 'notify' in bridge ? bridge : null;
};

/** New versions of the desktop app. Null in a browser, and in an older desktop app. */
export const desktopUpdates = (): Pick<DesktopBridge, 'menu' | 'act' | 'onUpdate'> | null => {
  const bridge = desktopBridge();
  return bridge && 'onUpdate' in bridge ? bridge : null;
};

/** Answers to a check for a new version. Null in a browser, and in an older desktop app, which shows them itself. */
export const desktopChecks = (): Pick<DesktopBridge, 'onCheck'> | null => {
  const bridge = desktopBridge();
  return bridge && 'onCheck' in bridge ? bridge : null;
};

/** The system's own window to choose a folder. Null in a browser, and in an older desktop app. */
export const desktopFolders = (): Pick<DesktopBridge, 'chooseFolder'> | null => {
  const bridge = desktopBridge();
  return bridge && 'chooseFolder' in bridge ? bridge : null;
};

/**
 * The app's menu, for the page to draw. Null in a browser, on a phone, and in an older desktop app
 * that shows another computer's newer page and still has a menu bar of its own.
 */
export const desktopMenu = (): Pick<DesktopBridge, 'menu' | 'act'> | null => {
  const bridge = desktopBridge();
  return bridge && 'menu' in bridge ? bridge : null;
};
