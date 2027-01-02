import type { DesktopCheck, DesktopUpdate } from '@orc/contracts';
import type { AutoUpdater } from 'electron';
import type { AppUpdater } from 'electron-updater';

const MINUTE = 60_000;
/** Not at once: opening the page and starting the agents come first. */
const FIRST_LOOK_MS = MINUTE;
const LOOK_EVERY_MS = 4 * 60 * MINUTE;
/** Between two looks that a linked computer is the reason for, whatever it says and however often. */
const HEARD_LOOK_MS = 10 * MINUTE;
/** Of versions that linked computers have named. One that makes them up gets no further looks. */
const MAX_HEARD = 20;
const IDLE_LOOK_MS = 15_000;
/** Between two turns of the same work nobody works for a moment. Only this many looks in a row count as done. */
const IDLE_LOOKS = 4;

/** What the owner wants with agents at work: relaunch, relaunch once they are done, or neither. */
export type RelaunchAnswer = 'now' | 'later' | 'no';

/** The details are for the app's own message. The page gets none: it can be another computer's. */
type Failure = { found: 'unpublished' | 'not_yet' | 'error'; details: string };
export type CheckResult = Exclude<DesktopCheck, { found: Failure['found'] }> | Failure;

/** electron-updater gives this one two different codes, but always this text. */
const UNPUBLISHED = 'No published versions on GitHub';

/** The release is there, but not the file in which this system looks for it. */
const NO_FILE = 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND';

const failure = (error: Error): Failure => ({
  found: (error as { code?: unknown }).code === NO_FILE ? 'not_yet' : error.message.startsWith(UNPUBLISHED) ? 'unpublished' : 'error',
  details: error.message,
});

export interface UpdateParts {
  updater: Pick<AppUpdater, 'on' | 'checkForUpdates' | 'quitAndInstall' | 'autoDownload' | 'autoInstallOnAppQuit' | 'currentVersion'>;
  /** False in an unsigned app on a Mac, which may not replace itself. There the owner gets the download page. */
  canInstall: boolean;
  /** What installs on a Mac. It checks the signature of a download first, and may refuse it. Null elsewhere. */
  system: Pick<AutoUpdater, 'on'> | null;
  /** Whether agents or checks run on this computer. Rejects when nobody can tell. */
  isWorking(): Promise<boolean>;
  ask(): Promise<RelaunchAnswer>;
  /** False when the owner keeps the app open for something that isn't saved. */
  mayLeave(): Promise<boolean>;
  /** Answers a check that the owner asked for. */
  tell(result: CheckResult): void;
  /** Ends the daemon. The installer would otherwise end it the hard way, in the middle of a turn. */
  prepare(): Promise<void>;
  /** The daemon is stopped, but the installer did not start. */
  onFailed(error: Error): void;
  openDownload(version: string): void;
  /** In a notification of the system: a version that a linked computer waits for is at hand. */
  notify(version: string, canInstall: boolean): void;
  onChange(): void;
}

export interface Updates {
  state(): DesktopUpdate;
  /** Looks for a new version now, and says what came of it. */
  check(): Promise<void>;
  /** Relaunches into the new version, or opens its download page. */
  act(): Promise<void>;
  /** A linked computer says that it has this version. Whatever it says, the app only looks where it always looks. */
  hear(version: string): void;
  start(): void;
}

/** Finds new versions, downloads them in the background and installs one when the owner says so. */
export const createUpdates = ({ updater, canInstall: canInstallAtFirst, system, isWorking, ask, mayLeave, tell, prepare, onFailed, openDownload, notify, onChange }: UpdateParts): Updates => {
  let version: string | null = null;
  /** Downloaded, but the system has not said yet whether it takes it. */
  let unchecked: string | null = null;
  let canInstall = canInstallAtFirst;
  let waiting: ReturnType<typeof setInterval> | null = null;
  let isRelaunching = false;
  /** A question or a check that the owner has not seen the end of. A second press adds nothing. */
  let isBusy = false;

  updater.autoDownload = canInstall;
  // Whoever quits with a new version at hand finds it at the next start.
  updater.autoInstallOnAppQuit = canInstall;
  const heard = new Set<string>();
  let notified: string | null = null;
  let heardLook: { at: number; next: ReturnType<typeof setTimeout> | null } = { at: -Infinity, next: null };
  const notifyOnce = () => {
    if (!version || heard.size === 0 || notified === version) return;
    notified = version;
    notify(version, canInstall);
  };
  const offer = (found: string) => {
    version = found;
    onChange();
    notifyOnce();
  };
  updater.on('update-available', (info: { version: string }) => {
    if (!canInstall) offer(info.version);
  });
  updater.on('update-downloaded', (info: { version: string }) => {
    if (system && canInstall) unchecked = info.version;
    else offer(info.version);
  });
  system?.on('update-downloaded', () => {
    if (unchecked) offer(unchecked);
    unchecked = null;
  });
  // For example a signature it doesn't accept, or an app that was opened from its dmg. It would
  // refuse the next one too, so until the next start the owner gets the download page.
  system?.on('error', () => {
    if (isRelaunching) return;
    canInstall = false;
    updater.autoDownload = false;
    stopWaiting();
    if (unchecked) offer(unchecked);
    else onChange();
    unchecked = null;
  });
  // Without a listener an error would end the app. A failed check comes back from the check itself.
  updater.on('error', error => {
    if (isRelaunching) onFailed(error);
  });

  const stopWaiting = () => {
    if (waiting) clearInterval(waiting);
    waiting = null;
  };

  const relaunch = async () => {
    if (isRelaunching) return;
    isRelaunching = true;
    stopWaiting();
    if (!(await mayLeave())) {
      isRelaunching = false;
      return onChange();
    }
    await prepare();
    updater.quitAndInstall(true, true);
  };

  /** Nobody can tell: then the owner decides, as if agents worked. */
  const isAnyoneWorking = async (): Promise<boolean> => {
    try {
      return await isWorking();
    } catch {
      return true;
    }
  };

  const waitForAgents = () => {
    let idle = 0;
    stopWaiting();
    waiting = setInterval(async () => {
      const mine = waiting;
      idle = (await isAnyoneWorking()) ? 0 : idle + 1;
      // The owner may have changed their mind meanwhile.
      if (idle >= IDLE_LOOKS && waiting === mine) await relaunch();
    }, IDLE_LOOK_MS);
  };

  const once = async (work: () => Promise<void>) => {
    if (isBusy || isRelaunching) return;
    isBusy = true;
    try {
      await work();
    } finally {
      isBusy = false;
    }
  };

  const act = () =>
    once(async () => {
      if (!version) return;
      if (!canInstall) return openDownload(version);
      if (!waiting && !(await isAnyoneWorking())) return relaunch();
      const answer = await ask();
      if (answer === 'now') return relaunch();
      if (answer === 'later') waitForAgents();
      else stopWaiting();
      onChange();
    });

  /** In the background nobody asked, so being offline is no news. */
  const look = async (): Promise<Failure['found'] | null> => {
    // The file that is about to be installed must not be replaced now.
    if (waiting || isRelaunching) return null;
    try {
      const result = await updater.checkForUpdates();
      result?.downloadPromise?.catch(() => {});
      return null;
    } catch (error) {
      return failure(error as Error).found;
    }
  };

  const lookForHeard = () => {
    heardLook.next ??= setTimeout(
      async () => {
        heardLook = { at: Date.now(), next: null };
        const problem = await look();
        // The release is there, and the file for this system follows.
        if (problem === 'not_yet') lookForHeard();
        // Such as without the internet. The next time that computer connects is a new reason.
        else if (problem) heard.clear();
      },
      Math.max(0, heardLook.at + HEARD_LOOK_MS - Date.now()),
    );
  };

  return {
    state: () => {
      if (!version) return { step: 'none' };
      if (!canInstall) return { step: 'available', version };
      return { step: waiting ? 'waiting' : 'ready', version };
    },
    act,
    check: async () => {
      if (version) return act();
      await once(async () => {
        try {
          const result = await updater.checkForUpdates();
          result?.downloadPromise?.catch(error => tell(failure(error as Error)));
          if (!result?.isUpdateAvailable) return tell({ found: 'nothing', version: updater.currentVersion.version });
          if (canInstall) tell({ found: 'update', version: result.updateInfo.version });
          else openDownload(result.updateInfo.version);
        } catch (error) {
          tell(failure(error as Error));
        }
      });
    },
    hear: said => {
      if (heard.has(said) || heard.size >= MAX_HEARD) return;
      heard.add(said);
      if (version === said) notifyOnce();
      else lookForHeard();
    },
    start: () => {
      setTimeout(look, FIRST_LOOK_MS);
      setInterval(look, LOOK_EVERY_MS);
    },
  };
};
