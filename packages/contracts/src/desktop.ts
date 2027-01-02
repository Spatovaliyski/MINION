import type { AgentAddress, Id } from './common.ts';
import type { VideoLook, VideoSeen } from './videos.ts';

/**
 * What the desktop app and the daemon it started say to each other over Node's IPC channel.
 * Both sides are the same build, so nothing here is checked at run time.
 */
export type ToDaemon =
  | { type: 'link' }
  | { type: 'working' }
  | { type: 'stop' }
  /** Answered to `look`. */
  | { type: 'looked'; id: number; page: LookedPage | { problem: string } }
  /** Answered to `watch`. */
  | { type: 'watched'; id: number; seen: VideoSeen | { problem: string } };

export type DaemonFailure = 'already_running' | 'port_taken' | 'other';

/** What would be lost if this computer's MINION ended now. */
export interface WorkingNow {
  /** Agents in a turn and checks that run here, for its own projects. */
  own: number;
  /** The names of the linked computers whose agents or checks run here. */
  others: string[];
}

export type FromDaemon =
  | { type: 'ready'; port: number }
  /** A new one-time link, answered to `link`. */
  | { type: 'link'; url: string }
  /** Answered to `working`. */
  | { type: 'working'; now: WorkingNow }
  /** A linked computer says that it has this newer version. It can say anything, so this is only a reason to look where the app always looks. */
  | { type: 'newer'; version: string }
  | { type: 'failed'; reason: DaemonFailure; message: string }
  /** An agent wants to see a page of a program on this PC. The app opens it where the owner doesn't see it, and answers with `looked`. `ownPorts`: of MINION. */
  | { type: 'look'; id: number; address: string; isNarrow: boolean; ownPorts: number[] }
  /** An agent wants to see more of a video that the owner attached. The app has what it takes to read one, and answers with `watched`. */
  | { type: 'watch'; id: number; wanted: VideoLook };

/** Names and addresses under which a program on this computer is reached. */
export const LOOPBACK = /^(localhost\.?|.+\.localhost\.?|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])$/i;

/** The address of a page on this computer, as somebody typed it. Null for any other. Without a scheme it is plain HTTP, which a dev server speaks. */
export const localPageAddress = (text: string): string | null => {
  const trimmed = text.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return null;
  const written = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const url = URL.canParse(written) ? new URL(written) : null;
  return url && /^https?:$/.test(url.protocol) && url.username === '' && url.password === '' && LOOPBACK.test(url.hostname) ? url.href : null;
};

/** How a page looked a moment after it was there. All of it comes from that page, so it is as trusted as the web. */
export interface LookedPage {
  /** Where it ended up. */
  address: string;
  title: string;
  /** What can be read on it, cut. */
  text: string;
  /** What it wrote to its console as errors, the first ones, cut. */
  errors: string[];
  /** A JPEG file in base64. */
  picture: string;
}

/** Where the preview lies in MINION's page, in the page's own pixels, and for which chat. */
export interface PreviewPlace {
  projectId: Id;
  to: AgentAddress;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A spot the owner marked in the preview of their app, for a message they have not sent yet. */
export interface PreviewMark {
  projectId: Id;
  /** The chat whose message box the preview was opened from: the Manager's or a role's. */
  to: AgentAddress;
  /** The owner's note and where the spot is. */
  text: string;
  /** A screenshot with the spot ringed, as a PNG file in base64. */
  picture: string;
}

/** What the menu inside the page can ask of the desktop app. */
export type DesktopAction =
  | 'connect'
  | 'useThisComputer'
  | 'openInBrowser'
  | 'startAtSignIn'
  | 'checkForUpdate'
  /** Relaunches into the new version, or opens its download page where the app can't replace itself. */
  | 'update'
  | 'reload'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'quit';

/** A newer version of the desktop app itself, whichever computer its window shows. */
export type DesktopUpdate =
  | { step: 'none' }
  /**
   * `available`: the owner has to download it. `ready`: downloaded, and installed by a relaunch.
   * `waiting`: relaunches by itself once no agent works.
   */
  | { step: 'available' | 'ready' | 'waiting'; version: string };

/**
 * What came of a check for a new version that the owner asked for. `unpublished`: there is none to get at all yet. `not_yet`: the newest
 * one has no file for this system so far, as in the hours in which Apple checks it.
 */
export type DesktopCheck = { found: 'nothing' | 'update'; version: string } | { found: 'unpublished' | 'not_yet' | 'error' };

export interface DesktopMenuState {
  /** The window shows another computer's MINION. */
  isRemote: boolean;
  /** Whether the app starts when the owner signs in. Null where this page can't change that. */
  startsAtSignIn: boolean | null;
  /** Null where the app can't look for one, as when it runs without an installer. An older app leaves it out. */
  update?: DesktopUpdate | null;
}

/** A system notification, as the page words it. It can show on a lock screen, so it says nothing an agent wrote. */
export interface DesktopNotice {
  title: string;
  body: string;
  /** One with the same tag replaces an earlier one. */
  tag: string;
  /** The address inside the app that pressing it opens. */
  to: string;
}

/**
 * A page with a meta tag of this name keeps room for the window's controls, which the app then
 * draws over it. Any other page gets a window with a title bar. Also written in apps/web/index.html.
 */
export const TITLE_AREA_MARK = 'minion-title-area';

/**
 * All that the desktop app gives the page in its window, as `window.minionDesktop`. A browser and a
 * phone have none of it. The page can ask for the preview window and take what the owner marked
 * there. It never learns the address that was previewed, except as the owner reads it in `text`.
 * It can also draw the app's menu, and have the system show a notification.
 */
export interface DesktopBridge {
  /** In a window of its own. */
  openPreview(projectId: Id, to: AgentAddress): Promise<void>;
  /**
   * Puts the preview over this part of the page, and null takes it off again without closing it. The app draws it, with a
   * bar of its own, so the page can neither see into it nor steer it. An older app leaves this out.
   */
  placePreview(place: PreviewPlace | null): Promise<void>;
  /** `take` answers whether the mark is now in a message box. Returns how to stop listening. */
  onMark(take: (mark: PreviewMark) => Promise<boolean>): () => void;
  /** Null while the window switches to another computer. */
  menu(): Promise<DesktopMenuState | null>;
  /** Where another computer's page could do harm with it, the app asks the owner first, or does nothing. */
  act(action: DesktopAction): Promise<void>;
  /** False when the system didn't show it. */
  notify(notice: DesktopNotice): Promise<boolean>;
  /** `take` gets the `to` of a pressed notification, once the window is up. Returns how to stop listening. */
  onOpen(take: (to: string) => void): () => void;
  /** `take` gets each change of `update` in the menu's state. Returns how to stop listening. */
  onUpdate(take: (update: DesktopUpdate) => void): () => void;
  /**
   * `take` gets the answer to each check for a new version, to show it. While nobody listens, the
   * app shows it itself. Returns how to stop listening. An older app leaves this out.
   */
  onCheck(take: (check: DesktopCheck) => void): () => void;
  /**
   * The system's own window to choose a folder, which starts at `start` if that is one. Null when
   * nothing was chosen, and for another computer's page. An older app leaves this out.
   */
  chooseFolder(start?: string): Promise<string | null>;
}
