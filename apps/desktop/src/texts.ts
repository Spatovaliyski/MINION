import { APP_NAME, type DaemonFailure, type WorkingNow } from '@orc/contracts';

/** Chromium's error numbers for a certificate it doesn't accept. */
const isCertificateError = (code: number): boolean => code <= -200 && code > -300;

/** What people read in the app's own menus and messages. The page inside has its texts in apps/web. */
export const texts = {
  open: `Open ${APP_NAME}`,
  connect: 'Connect to another computer…',
  useThisComputer: 'Use this computer',
  openInBrowser: 'Open in the browser',
  atSignIn: 'Start when I sign in',
  quitLocal: 'Quit and stop the agents',
  quit: 'Quit',
  checkForUpdate: 'Check for updates',
  updateReady: (version: string): string => `Relaunch to update to ${version}`,
  updateWaiting: (version: string): string => `Updates to ${version} when the agents are done`,
  updateAvailable: (version: string): string => `Get version ${version}…`,
  relaunchQuestion: `Relaunch ${APP_NAME} while agents or checks run?`,
  relaunchDetail: 'Relaunching stops them on this computer. Their tasks go on after the update.',
  relaunchNow: 'Relaunch now',
  relaunchLater: 'When they are done',
  notNow: 'Not now',
  updateQuestion: `Update ${APP_NAME} on this computer?`,
  updateDetail: 'The other computer keeps running and is not updated.',
  updateNow: 'Update',
  updateNone: (version: string): string => `You have the newest version, ${version}.`,
  updateFound: (version: string): string => `Version ${version} is being downloaded.`,
  updateFoundDetail: `You can go on working. ${APP_NAME} shows a button when it is ready.`,
  updateUnpublished: `No version of ${APP_NAME} has been published yet.`,
  updateNotYet: "The newest version isn't there yet for this system. It usually follows within a few hours.",
  updateCheckFailed: "Couldn't get the update.",
  updateNoticeTitle: (version: string): string => `${APP_NAME} ${version} is here`,
  updateNoticeReady: 'A linked computer already has a newer version. Relaunch to update, so that the two can work together again.',
  updateNoticeAvailable: 'A linked computer already has a newer version. Download it, so that the two can work together again.',
  updateFailedTitle: `${APP_NAME} was not updated`,
  app: APP_NAME,
  view: 'View',
  window: 'Window',
  reload: 'Reload',
  connectTitle: `Connect ${APP_NAME}`,
  stopQuestion: 'Stop the agents on this computer?',
  stopDetail: `${APP_NAME} stops running here while this window shows another computer. Phones and computers that use this one lose it.`,
  stopAndConnect: 'Stop and connect',
  cancel: 'Cancel',
  useThisQuestion: 'Use this computer?',
  useThisDetail: `This window stops showing the other computer. ${APP_NAME} and its agents start here.`,
  unsavedQuestion: 'Leave without saving?',
  unsavedDetail: 'A file in the editor has changes that are not saved. They will be lost.',
  leave: 'Leave without saving',
  keepEditing: 'Keep editing',
  quitQuestion: `Quit ${APP_NAME} on this computer?`,
  quitDetail: 'The agents on the other computer keep running.',
  quitWorkQuestion: `Quit ${APP_NAME} while it works?`,
  quitWorkDetail: (now: WorkingNow | null): string => {
    if (!now) return `${APP_NAME} can't tell whether agents or checks run right now. If they do, they stop.`;
    const { own, others } = now;
    return [
      own > 0 && 'Agents or checks for projects of this computer run right now. They stop, and go on once it is open again.',
      others.length > 0 && `This computer works for ${others.join(', ')} right now. That work stops here.`,
    ]
      .filter(Boolean)
      .join('\n');
  },
  badAddress: 'Use the https address that the other computer shows, or paste its pairing link.',
  busy: 'Still opening. Try again in a moment.',
  stoppedTitle: `${APP_NAME} stopped`,
  loadFailed: (origin: string, code: number, name: string): string => {
    if (isCertificateError(code)) {
      return `This computer doesn't trust the certificate of ${origin} yet. On that computer, open Settings, then Home network, and follow the steps there.`;
    }
    return `Can't reach ${origin}. Is that computer on and awake, and is ${APP_NAME} running there? (${name})`;
  },
  startFailed: (reason: DaemonFailure, details: string): string => {
    if (reason === 'already_running') return `${APP_NAME} is already running on this computer, probably in a terminal. Stop it there with Ctrl+C, then try again.`;
    if (reason === 'port_taken') return `Another program uses the port of ${APP_NAME}. Close it, then try again.`;
    return `${APP_NAME} could not start. ${details}`;
  },
  previewTitle: 'Preview of your app',
  previewRemote: 'This preview runs on this computer, so localhost means this computer, not the one MINION runs on.',
  previewAbout: `This is your app as it runs now. It gets nothing from ${APP_NAME}.`,
  previewTypeAddress: 'Type the address of your app, then press Open.',
  previewOpening: (address: string): string => `Opening ${address}…`,
  previewPress: 'Press Mark a spot.',
  previewBadAddress: 'Use an http or https address, such as localhost:5173.',
  previewOwnAddress: `That is ${APP_NAME} itself. Use the address of your app.`,
  previewLoadFailed: (address: string, name: string): string => `Can't open ${address}. Is your app running? (${name})`,
  previewMarkAgain: 'Click the spot in the picture again.',
  previewElsewhere: `${APP_NAME} shows another computer now. Open the preview again from your project.`,
  previewNotTaken: `${APP_NAME} didn't take it. Look at its message box, then try again.`,
  // The next nine are read by an agent.
  lookNothing: (address: string, name: string): string => `Can't open ${address}: ${name}. Is the program running?`,
  lookTooLong: 'The page took too long',
  lookLeaves: (address: string): string => `The page leads to ${address}. Only pages on this PC can be looked at.`,
  lookBlocked: (address: string): string => `Not loaded here, where only this PC can be reached: ${address}`,
  lookElsewhere: 'You can only look at a page on this PC, and not at MINION itself',
  lookBusy: 'Too many pages are being looked at. Try again in a moment.',
  watchNothing: 'The video could not be read',
  watchTooLong: 'Reading the video took too long',
  watchBusy: 'Another video is being read right now. Try again in a moment.',
  /** Goes into the message to the agent, so it is one short line besides what the owner wrote. */
  markText: (note: string, fromLeft: number, fromTop: number, address: string): string => {
    const where = `(The spot ringed in the picture is ${fromLeft}% from the left and ${fromTop}% from the top of ${address})`;
    return note === '' ? where : `${note}\n${where}`;
  },
};
