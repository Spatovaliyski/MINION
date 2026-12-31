import type { DesktopNotice } from '@orc/contracts';
import { desktopNotices } from 'utils/desktop';

// Namespaced so it can't collide with another app on the same origin.
const STORAGE_KEY = 'minion.notices';
const ICON = '/icon-192.png';

const readChoice = (): string | null => {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

/**
 * System notifications on this device: through the desktop app, which also shows them from the tray,
 * or through the browser while the page is open.
 */
export class NoticesService {
  private readonly desktop = desktopNotices();
  /** Where storage fails, the choice holds for as long as the page. */
  private chosen: string | null = null;

  channel(): NoticesService.Channel {
    if (this.desktop) return 'desktop';
    return typeof window.Notification === 'function' ? 'browser' : 'none';
  }

  /** The desktop app may show them until the owner says no; a browser only after the owner said yes. */
  isOn(): boolean {
    const choice = readChoice() ?? this.chosen;
    const channel = this.channel();
    if (channel === 'desktop') return choice !== 'off';
    return channel === 'browser' && choice === 'on' && window.Notification.permission === 'granted';
  }

  choose(isOn: boolean) {
    this.chosen = isOn ? 'on' : 'off';
    try {
      window.localStorage.setItem(STORAGE_KEY, this.chosen);
    } catch {
      // Private-mode browsers reject writes.
    }
  }

  /** The browser won't ask again. */
  isBlocked(): boolean {
    return this.channel() === 'browser' && window.Notification.permission === 'denied';
  }

  /** Whether this page may show them. A browser asks its user, who must have just pressed something. */
  async allow(): Promise<boolean> {
    return this.channel() !== 'browser' || (await window.Notification.requestPermission()) === 'granted';
  }

  /** `open` gets the address when it is pressed; for the desktop app see `onOpen`. False: not shown. */
  async show(notice: DesktopNotice, open: (to: string) => void): Promise<boolean> {
    try {
      if (this.desktop) return await this.desktop.notify(notice);
      const { title, body, tag, to } = notice;
      // With a tag, two tabs that tell of the same leave one notification.
      const shown = new window.Notification(title, { body, tag, icon: ICON });
      shown.onclick = () => {
        window.focus();
        open(to);
        shown.close();
      };
      return true;
    } catch {
      // Chrome on a phone has `Notification` and only lets a service worker show one.
      return false;
    }
  }

  /** Presses of notifications that the desktop app showed. Returns how to stop listening. */
  onOpen(open: (to: string) => void): () => void {
    return this.desktop?.onOpen(open) ?? (() => {});
  }
}

export namespace NoticesService {
  /** `none`: this browser can't show notifications. */
  export type Channel = 'desktop' | 'browser' | 'none';
}
