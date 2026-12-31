// The browser's and the desktop app's notifications, which jsdom has neither of. For tests only.
import type { DesktopNotice } from '@orc/contracts';

export interface Shown {
  title: string;
  options: NotificationOptions;
  onclick: (() => void) | null;
  close: () => void;
}

/** A browser that can show notifications. The test is responsible for `vi.unstubAllGlobals()`. */
export const installNotification = ({ permission = 'granted' as NotificationPermission, answer = 'granted' as NotificationPermission, isBroken = false } = {}) => {
  const shown: Shown[] = [];
  class FakeNotification implements Shown {
    static permission = permission;
    static requestPermission = vi.fn(async () => (FakeNotification.permission = answer));
    onclick: (() => void) | null = null;
    close = vi.fn();
    readonly title: string;
    readonly options: NotificationOptions;
    constructor(title: string, options: NotificationOptions) {
      // As Chrome on a phone, which only lets a service worker show one.
      if (isBroken) throw new TypeError('Illegal constructor');
      this.title = title;
      this.options = options;
      shown.push(this);
    }
  }
  vi.stubGlobal('Notification', FakeNotification);
  return { shown, requestPermission: FakeNotification.requestPermission };
};

/** The desktop app as far as notifications go. `press` is a press on one with this address. */
export const installDesktop = ({ isShown = true } = {}) => {
  let take: ((to: string) => void) | null = null;
  const bridge = {
    openPreview: vi.fn(async () => {}),
    onMark: () => () => {},
    notify: vi.fn(async (_notice: DesktopNotice) => isShown),
    onOpen: (next: (to: string) => void) => {
      take = next;
      return () => void (take = null);
    },
  };
  vi.stubGlobal('minionDesktop', bridge);
  return { notify: bridge.notify, press: (to: string) => take!(to) };
};
