import type { Ms, ProviderId } from './common.ts';

const SECOND: Ms = 1000;
const MINUTE: Ms = 60 * SECOND;
const HOUR: Ms = 60 * MINUTE;
const GB = 1024 ** 3;

// Quota -------------------------------------------------------------------

/** The lead is told, so it can plan around the account while there is still room. */
export const QUOTA_TELL_LEAD_PCT = 80;
/** Enough left for a running agent to commit, write a handoff and stop cleanly. */
export const QUOTA_WIND_DOWN_PCT = 90;
/** Not 100: a turn started above this would probably be cut off half way through. */
export const QUOTA_STOP_PCT = 97;
/** Three missed refreshes. An older number says little about an account in use. */
export const QUOTA_STALE_MS = 15 * MINUTE;
/** Providers update slowly, and each check starts a program. */
export const QUOTA_REFRESH_MS = 5 * MINUTE;
/** A limit without a reset time would otherwise be retried in a tight loop. Doubles up to the maximum. */
export const LIMIT_RETRY_FIRST_MS = 15 * MINUTE;
export const LIMIT_RETRY_MAX_MS = 2 * HOUR;
/** Logins expire without telling anyone. */
export const ACCOUNT_CHECK_MS = 24 * HOUR;

export type QuotaLevel = 'unknown' | 'normal' | 'warn' | 'wind_down' | 'stop';

export const quotaLevel = (usedPct: number | null): QuotaLevel => {
  if (usedPct === null) return 'unknown';
  if (usedPct >= QUOTA_STOP_PCT) return 'stop';
  if (usedPct >= QUOTA_WIND_DOWN_PCT) return 'wind_down';
  if (usedPct >= QUOTA_TELL_LEAD_PCT) return 'warn';
  return 'normal';
};

export const isStale = (observedAt: Ms, now: Ms): boolean => now - observedAt > QUOTA_STALE_MS;

/**
 * Whether a reading still says something about now. Usage only falls at a reset, so an old
 * reading holds until its own reset time; without one it is trusted only while fresh.
 */
export const readingApplies = (reading: { observedAt: Ms; resetsAt: Ms | null }, now: Ms): boolean =>
  reading.resetsAt === null ? !isStale(reading.observedAt, now) : reading.resetsAt > now;

// Commands ----------------------------------------------------------------

/** An agent that asks for so many dangerous commands in one turn is stopped. One can be a mistake, and the owner allowing one doesn't count. */
export const MAX_DANGEROUS_PER_TURN = 3;

// Pictures ----------------------------------------------------------------

/** Per message or task. */
export const MAX_PICTURES = 5;
/** Both providers take more. More would only be scaled down there, after being paid for on the way. */
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** Of one message or task together. */
export const MAX_PICTURES_BYTES = 10 * 1024 * 1024;
/** Claude refuses a longer side. */
export const MAX_PICTURE_SIDE = 8000;
/** The long side that the app scales a picture to where it has to. Agents look at no more, so it would only cost time. */
export const SHRUNK_PICTURE_SIDE = 2576;
/** What one turn hands to an agent: a task and a message, each with all it may have. Messages with more wait for the next one. */
export const MAX_TURN_PICTURES = 20;
export const MAX_TURN_PICTURE_BYTES = 20 * 1024 * 1024;
/** After this many turns that the provider refused because of a picture, it is left out, or it would block its chat for good. */
export const MAX_PICTURE_FAILURES = 2;
/** How long the copy of a picture that an agent looked at is kept, for the owner to see it too. */
export const SEEN_PICTURES_KEEP_MS = 30 * 24 * 3_600_000;
/** Of all those copies together. Beyond it the oldest go first. */
export const MAX_SEEN_PICTURES_BYTES = 500 * 1024 * 1024;
/** For a request with pictures, which a phone may send over a slow network: the page and the daemon wait this long. */
export const UPLOAD_TIMEOUT_MS = 3 * 60_000;

// Videos ------------------------------------------------------------------

/** One per message or task. */
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
export const MAX_VIDEO_MS = 30 * 60_000;
export const MOMENTS_PER_SHEET = 9;
/** Of the overview that comes with a message. Its sheets count with the pictures in MAX_PICTURES_BYTES. */
export const MAX_VIDEO_SHEETS = 5;
/** Of one call of `see_video`. */
export const MAX_SEEN_MOMENTS = 4 * MOMENTS_PER_SHEET;
/** What an agent can look at in one turn, about 3,000 tokens each. */
export const MAX_TURN_SHEETS = 24;
/** A file that was sent and never got its message, such as of a draft that was given up. */
export const UNSENT_VIDEO_KEEP_MS = 24 * 3_600_000;
/** What an upload must leave free on the disk. */
export const VIDEO_DISK_RESERVE_BYTES = 2 * 1024 ** 3;
/** An upload may take long on a slow network, but not stand still. */
export const VIDEO_UPLOAD_SILENCE_MS = 60_000;
export const VIDEO_UPLOAD_TIMEOUT_MS = 60 * 60_000;

// Loops -------------------------------------------------------------------

/** Five workers finishing together should cost one lead turn. Owner messages skip the wait. */
export const MESSAGE_BATCH_MS = 10 * SECOND;
/** Commands that several workers ask about at once cost one turn too, but each of them stands still meanwhile. */
export const REQUEST_BATCH_MS = 2 * SECOND;
/**
 * How long a request of a worker waits for the Manager, and then, or from the start, for the owner. After that it is declined, so that no
 * worker stands still for a night. Nothing is ever allowed by waiting. A worker's question goes from the Manager to the owner after it.
 */
export const DECIDES_MS = 5 * MINUTE;
/** Of a command that the Manager decides about. It has to see all of it, and a longer one would cost too much: that goes to the owner. */
export const MAX_LEAD_COMMAND = 4000;
/** Gate failures and lead change requests each use one. The next goes to the owner. */
export const MAX_CORRECTIVE_PASSES = 2;
/** Conflicts with the base branch that a worker resolves. They are nobody's mistake, so they use no corrective pass, but they must come to an end. */
export const MAX_CONFLICTS = 5;
/** How long others that change the same files wait for a task that resolves a conflict. Otherwise it would meet the next one. */
export const CONFLICT_PLACE_MS = 30 * 60_000;
/** Files that are named with the facts of a branch. The counts are of all of them. */
export const MAX_FACT_FILES = 200;
/**
 * With nothing open and no answer for so long, the next message of the owner starts a new chat with the Manager, from a summary.
 * The provider would read the whole old one again, for a goal that it is seldom about.
 */
export const LEAD_QUIET_MS = 60 * 60_000;
/** In tokens. A shorter chat goes on: a new one has to read nearly as much. */
export const LEAD_SHORT_CHAT = 30_000;
/** How long a fresh review may take, its wait for an account included. After that the owner is asked. */
export const FRESH_REVIEW_MS = 30 * 60_000;
/** How often the Manager can send a task back to work that has stopped, in all its life. After that only the owner can. */
export const MAX_LEAD_FREES = 2;
/** One retry for a crash. A second failure in a row is rarely chance. */
export const MAX_ERROR_RETRIES = 1;
/** One reminder for a turn that ended without a result or a question. */
export const MAX_NUDGES = 1;
/** Interruptions in a row that nobody asked for, such as a crash of the app. Then the owner has a look. */
export const MAX_UNASKED_INTERRUPTIONS = 3;
/** The same failure before an agent said anything, on one account and model, across all tasks. */
export const MAX_START_FAILURES = 3;
/**
 * A turn without any sign of life ends as a failure instead of holding its slot for hours. The
 * time an approval or a tool is open doesn't count. A starting point: thinking can be long.
 */
export const TURN_SILENCE_MS = 15 * MINUTE;
/** For one command of a worker, whose turn ends with it. The owner can change it. A program that never ends, such as a server, would hold the task for ever. */
export const DEFAULT_COMMAND_MINUTES = 60;
/** Counted since the last owner message, task state change or resume, so ordinary chat never triggers it. */
export const MAX_LEAD_TURNS_IN_A_ROW = 3;
/** Turns of the Manager that only read what a role answered it, or what a worker wants to run. Others caused those, so they have a limit of their own. */
export const MAX_ROLE_ANSWERS_IN_A_ROW = 10;
/** A starting point, not a measurement. It stops a runaway loop from emptying an account overnight. */
export const DEFAULT_TURNS_PER_HOUR = 30;
/** Moving to another account loses the conversation, so a short wait is cheaper. */
export const SESSION_AFFINITY_MS = 30 * MINUTE;
/** Workers only: a Manager's turn comes on top, so workers can never keep it from answering. */
export const DEFAULT_MAX_PARALLEL = 2;

// Slots and machine -------------------------------------------------------

/** A slot is one running turn or one gate run, not a process: Codex runs many turns in one. */
export const DEFAULT_LEAD_SLOTS = 2;
/**
 * Conversations with other roles use the Managers' slots, since they need as little of the machine
 * and must never take one from a worker. The last slot stays free for a Manager, unless it is the
 * only one: then the conversation comes after the Managers that wait.
 */
export const adviserSlots = (leadSlots: number): number => Math.max(1, leadSlots - 1);
/** A Manager runs no tests, so it needs far less than a worker. An estimate as well. */
export const RAM_PER_LEAD_BYTES = GB / 2;
/** Work must always be able to continue, even on a full machine. The resource guard is what stops it. */
export const MIN_WORKER_SLOTS = 1;
/** Above this, test suites compete more than agents gain. The owner can override it. */
export const MAX_WORKER_SLOTS = 3;
/** An agent plus the tests it runs. An estimate, to be tuned on real projects. */
export const RAM_PER_AGENT_BYTES = 2 * GB;
export const MIN_FREE_RAM_BYTES = 2 * GB;
/** Worktrees with their own node_modules fill a disk quickly. */
export const MIN_FREE_DISK_BYTES = 10 * GB;

/** What the app's own files may take before it cleans up early and, if that isn't enough, starts nothing new. */
export const DEFAULT_DISK_LIMIT_GB = 20;
/** Temporary files of agents. A session that goes on the next morning may still look for them. */
export const KEEP_AGENT_TEMP_MS = 24 * 3_600_000;
/** Folders of cancelled tasks. Their work is on the branch by then, and the branch stays. */
export const KEEP_CANCELLED_FOLDER_MS = 7 * 24 * 3_600_000;
/** Measuring reads the size of every file, so not more often than this. */
export const STORAGE_CHECK_MS = 10 * 60_000;

/**
 * Memory used by our own processes counts as available. Counting only free memory would
 * lower the number of slots each time an agent starts.
 */
export const workerSlots = (
  ram: { ramFree: number; ramOurs: number },
  override: number | null = null,
  leadSlots: number = DEFAULT_LEAD_SLOTS,
): number => {
  if (override !== null) return override;
  const fits = Math.floor((ram.ramFree + ram.ramOurs - leadSlots * RAM_PER_LEAD_BYTES) / RAM_PER_AGENT_BYTES);
  return Math.min(MAX_WORKER_SLOTS, Math.max(MIN_WORKER_SLOTS, fits));
};

// Streams -----------------------------------------------------------------

/** Fast enough to read as live, slow enough that a long answer isn't thousands of rows. */
export const TEXT_BATCH_MS = 100;
/** A client this far behind is closed with `slow_client` instead of growing the daemon's memory. */
export const SOCKET_MAX_BUFFER_BYTES = 8 * 1024 ** 2;
/** Page scripts can't see protocol pings, so the stream has a frame of its own. */
export const SOCKET_PING_MS = 10 * SECOND;
/** Three missed frames and a little. The page then connects again. */
export const SOCKET_SILENCE_MS = 35 * SECOND;
/** Machine numbers are polled, because storing them as events would drown the log. */
export const SYSTEM_POLL_MS = 5 * SECOND;
export const TIMELINE_PAGE_DEFAULT = 50;
export const TIMELINE_PAGE_MAX = 200;
/** What a worker gets to see of a failed gate. The full log stays on disk. */
export const GATE_TAIL_LINES = 200;

// Access and holds --------------------------------------------------------

/** Long enough to scan a QR code, short enough that a photo of it is worthless. */
export const ONE_TIME_CODE_TTL_MS = 60 * SECOND;
/** Long enough to walk to the other PC and type it. */
export const TYPED_CODE_TTL_MS = 5 * 60 * SECOND;
/** The longest browsers allow. Without it the cookie ends with the browser, and a phone would need pairing again. */
export const DEVICE_COOKIE_MAX_AGE_SEC = 400 * 24 * 3600;
/** A forgotten "I'm testing" must not freeze a project for a day. */
export const OWNER_TESTING_DEFAULT_MINUTES = 60;
export const OWNER_TESTING_MAX_MINUTES = 480;

// Programs ----------------------------------------------------------------

/**
 * Codex: the oldest version tested here. Claude: the first that accepts MCP servers over
 * stdin; older ones would need the token on the command line, where other programs can read it.
 */
export const MIN_PROGRAM_VERSION: Record<ProviderId, string> = { claude: '2.1.326', codex: '0.162.1' };

/**
 * For work with a linked computer, on both sides. Work on one computer needs no such version. Reasons from the release notes of Git.
 * What the way of the commits is built on: `update-ref --stdin` that answers at once (2.34, before that both sides can wait for ever),
 * `safe.bareRepository` (2.38) and GIT_NO_LAZY_FETCH (2.45).
 * What keeps hostile commits from doing harm: a .gitattributes could write into the memory of Git (mended in 2.39.1), and links beside
 * submodules could run code (2.45.1 and 2.50.1; no submodule is opened here, so this is a second wall). 2.50.1 is the first version with all of them.
 * Not asked for: 2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1, 2.55.1 and 2.56.1 also mend a fault in merging (CVE-2026-105437). That concerns
 * every merge, also of work that was made here, and one lowest number can't tell those versions from the ones between them.
 */
export const MIN_LINK_GIT_VERSION = '2.50.1';

/** Of a task that the owner or the Manager writes. */
export const TASK_BRIEF_MAX_CHARS = 20_000;

// Linked computers --------------------------------------------------------

/** A helper that is silent for longer has lost its work, such as a laptop with a closed lid. */
export const HELPER_GRACE_MS = 5 * MINUTE;
/** A helper that answers no offer of work in this time doesn't get it. */
export const LINK_ANSWER_MS = 15 * SECOND;
/** How often linked computers tell each other how busy they are. */
export const LINK_LOAD_MS = 15 * SECOND;
/** One JSON message. Nothing longer is read, and no memory is set aside for an announced length. */
export const LINK_MAX_FRAME_BYTES = 1024 ** 2;
/** One piece of a pack, a picture, a log or a file. */
export const LINK_MAX_BINARY_BYTES = 256 * 1024;
/** What an agent can make a helper send at once: a question to the owner, or the call of a tool. */
export const LINK_MAX_ASK_BYTES = 256 * 1024;
/** From the main: a whole project with its history. */
export const LINK_MAX_PACK_BYTES = 2 * GB;
/** From a helper: the work of one job. */
export const LINK_MAX_RETURNED_PACK_BYTES = 256 * 1024 ** 2;
export const LINK_MAX_RETURNED_COMMITS = 500;
export const LINK_MAX_LOG_BYTES = 5 * 1024 ** 2;
/** Of one turn on a helper: its text, its events and its pictures. An honest agent stays far below. More ends its work, not the connection. */
export const LINK_MAX_TURN_BYTES = 20 * 1024 ** 2;
export const LINK_MAX_TURN_EVENTS = 50_000;
export const LINK_MAX_TURN_PICTURE_BYTES = 50 * 1024 ** 2;
/** Of one turn on a helper, at once. */
export const LINK_MAX_OPEN_ASKS = 10;
export const LINK_MAX_OPEN_TOOLS = 4;
export const LINK_MAX_TOOLS_PER_MINUTE = 120;
/** What a helper keeps in memory of one turn, for its own page. The oldest goes first. */
export const LENT_MAX_STEPS = 2000;
export const LENT_MAX_CHARS = 500_000;
/** How long after its end, and of how many. */
export const KEEP_LENT_WORK_MS = HOUR;
export const LENT_MAX_ENDED = 20;
/** Of all rows of a project that moves to another main. */
export const HANDOVER_MAX_ROWS_BYTES = GB;
/** Nobody has accepted it by then. */
export const HANDOVER_PROPOSAL_MS = 10 * MINUTE;
/** What a helper keeps of a project after it last heard from the main. */
export const KEEP_PROJECT_COPY_MS = 14 * 24 * HOUR;
/** How long one click looks for computers. */
export const LINK_FIND_MS = 10 * SECOND;
/** The same on every computer, unlike the other ports: who looks doesn't know yet whom. */
export const LINK_FIND_PORT = 4357;
export const LINK_FIND_GROUP = '239.255.77.73';
/** One packet, in both directions. */
export const LINK_FIND_BYTES = 512;
export const LINK_FIND_MAX = 20;
