import type {
  AccountStatus,
  AgentAddress,
  ApprovalMode,
  ApprovalStatus,
  AuthKind,
  ErrorKind,
  GatePhase,
  GateStatus,
  HoldKind,
  Id,
  MergePolicy,
  PushPolicy,
  ProjectMode,
  Ms,
  ProviderId,
  SandboxState,
  Sha,
  TaskKind,
  TaskState,
  TokenUse,
  TurnOutcome,
  TurnState,
  ContextUse,
} from './common.ts';
import type { DeviceKind } from './access.ts';
import type { BrainStatus } from './brain.ts';
import type { Note } from './memory.ts';
import type { Away, MergeYes } from './away.ts';
import type { BranchFacts, TaskConflict } from './branch.ts';
import type { ApprovalDetail, LeadPart } from './approval.ts';
import type { CommandRule, RememberedCommand } from './commands.ts';
import type { EventMap, EventType, StoredEvent } from './events.ts';
import type { ReviewFlag } from './gates.ts';
import type { Handoff } from './handoff.ts';
import type {
  HandoverProblem,
  HandoverState,
  JobKind,
  Lending,
  MachineSystem,
  MachineView,
  MainState,
  Offer,
  ProjectHelper,
  RemoteJobState,
  ProjectPlace,
} from './link.ts';
import type { HandoverReview, HandoverRow } from './handover.ts';
import type { HandoverRelease, OfferedAccount } from './linkMessages.ts';
import type { ProcOwner, ProcRef } from './platform.ts';
import type { QuotaReading } from './quota.ts';
import type { ModelInfo, ReportedSetup, TurnSetup } from './models.ts';
import type { PictureView } from './pictures.ts';
import type { VideoType } from './videos.ts';
import type { PushChoice, PushFailure } from './push.ts';
import type { Role, RoleInput } from './roles.ts';
import type { AwayReason, SchedulerInput, WaitReason } from './scheduler.ts';
import type { Settings, SettingsPatch } from './settings.ts';
import type { TodoList } from './todo.ts';
import type { TaskCore } from './transition.ts';
import type {
  AccountView,
  GateRunView,
  HoldView,
  MessageView,
  Overview,
  ProjectConfigSummary,
  ProjectSnapshot,
  ProjectUsage,
  ProjectView,
  QuestionView,
  RoleChatView,
  SessionView,
  TaskDetail,
  TaskView,
  TimelinePage,
} from './views.ts';

// Records -----------------------------------------------------------------
// What is stored, for use inside the daemon. Only views leave it.

export interface ProjectRecord {
  id: Id;
  name: string;
  rootPath: string;
  /** Used until minion.json has been read; after that the file decides. */
  baseBranch: string;
  /** Who answers in its chat. */
  mode: ProjectMode;
  mergePolicy: MergePolicy;
  pushPolicy: PushPolicy;
  /** False: the owner reviews the results, whatever the policy says. For every task without a choice of its own. */
  leadReviews: boolean;
  /** Changes to lockfiles, package.json and test settings can land after a fresh review. False: only the owner can let them. */
  freshReview: boolean;
  approvalMode: ApprovalMode;
  /** See `ProjectView.agentTodos`. */
  agentTodos: boolean;
  maxTurnsPerHour: number;
  leadPausedReason: string | null;
  leadWait: WaitReason[];
  /** Back-off after an overload. Also holds back owner messages. */
  leadNotBefore: Ms | null;
  config: ProjectConfigSummary;
  /** For every role. Not in the view, because views travel with every change. */
  rules: string;
  copyFiles: string[];
  /** See `projectMainSchema`. Only `setProjectMain` changes these three. */
  mainState: MainState;
  mainMachineId: Id | null;
  mainEpoch: number;
  /** The checks that helpers may run. Null: DEFAULT_HELPER_GATES. */
  helperGates: string[] | null;
  /** Where its agents work on tasks, unless a task has a choice of its own. */
  runsOn: ProjectPlace;
  createdAt: Ms;
  archivedAt: Ms | null;
}

/** The state of a conversation with a role other than the lead, whose own is in the project. */
export interface RoleChat extends Omit<RoleChatView, 'title'> {
  /** As `leadNotBefore`. */
  notBefore: Ms | null;
  /** As `leadTurnsInARow`. */
  turnsInARow: number;
}

export interface AccountRecord {
  id: Id;
  alias: string;
  provider: ProviderId;
  auth: AuthKind;
  homeDir: string;
  identity: string | null;
  plan: string | null;
  status: AccountStatus;
  sandbox: SandboxState;
  sandboxNote: string | null;
  checkedAt: Ms | null;
  loginExpiresAt: Ms | null;
  maxParallel: number;
  monthlyBudgetUsd: number | null;
  enabled: boolean;
  limitedUntil: Ms | null;
  /** Limits in a row without a reset time. Doubles the wait; 0 again after a turn that ends ok. */
  limitStrikes: number;
  models: ModelInfo[];
  createdAt: Ms;
  removedAt: Ms | null;
}

/** `failed`: it broke off. `hung`: it came to no end. `moved`: the base branch kept moving. */
export type SetbackKind = 'failed' | 'hung' | 'moved';
export type Setbacks = Partial<Record<SetbackKind, number>>;

export interface TaskRecord extends TaskCore {
  id: Id;
  projectId: Id;
  role: string;
  kind: TaskKind;
  title: string;
  brief: string;
  acceptance: string;
  /** See `TaskView.stateSince`. */
  stateSince: Ms;
  priority: number;
  /** Parked: nothing starts it until the owner or the Manager takes it out. Only a task that is `ready` goes in. */
  backlog: boolean;
  /** Since when the owner has an ended task off the board. Nothing else about it changes. */
  clearedAt: Ms | null;
  /** Chosen by the Manager or the owner. Counts only where the role says AUTO_MODEL, see `modelFor`. */
  model: string | null;
  /** As `model`, for roles with AUTO_EFFORT, see `effortFor`. */
  effort: string | null;
  dependsOn: Id[];
  /** The Manager needs the result before it can plan the rest, so it is woken when this task is merged or closed. */
  planAfter: boolean;
  /** The owner's choice for this task alone, see `ProjectRecord.leadReviews`. Null: as in the project. */
  leadReviews: boolean | null;
  /** See `TaskView.mayPush`. Only the owner gives it. Used up by one push, and over with a cancelled or closed task. */
  mayPush: boolean;
  /** Back-off after an overload. */
  notBefore: Ms | null;
  branch: string | null;
  worktree: string | null;
  /** The base commit its worktree was created from. */
  baseSha: Sha | null;
  headSha: Sha | null;
  /** Written by submit_result while the turn still runs, acted on when it ends. Counts for this turn only. */
  submission: { turnId: Id; summary: string; /** Of a report task: all of it, in Markdown. */ report?: string } | null;
  /** Stored before the fast-forward, so a restart can tell whether the merge happened. */
  mergeSha: Sha | null;
  mergeBaseSha: Sha | null;
  /** While it is checked together with other tasks: its merge with the commit below it, which is the base branch or the merge of the task before it. */
  stackSha: Sha | null;
  stackBaseSha: Sha | null;
  /** The last merge of that stack. The same for all its tasks. */
  stackTopSha: Sha | null;
  /** How often its check or merge had to begin again, by what was wrong. Counted until the task changes its state, so that it ends. */
  setbacks: Setbacks;
  flags: ReviewFlag[];
  handoff: Handoff | null;
  wait: WaitReason[];
  waitUntil: Ms | null;
  progressNote: string | null;
  lastError: string | null;
  /** The helper that has its folder and conversation. Null: this computer, or nobody yet. */
  machineId: Id | null;
  /**
   * Where it was chosen to run: THIS_COMPUTER or a helper of the project. Null: as the project. Can change only while `canChoosePlace`.
   * A helper that no longer works for the project is taken out of it.
   */
  runsOn: Id | null;
  /** One more each time it is given to a computer or taken from one. What comes with an older one is dropped. */
  runEpoch: number;
  /** It has commits of a helper that may not run here before they are approved. Over once the owner chose `continueHere`, unlike `makers`. */
  fromHelper: boolean;
  /**
   * Every helper that made commits of it, the first one first. Stays for good: a merge of their work always needs somebody's yes. With the
   * merge policy `lead` that of the Manager is enough, otherwise it is the owner's. See `mergeApprover`.
   */
  makers: Id[];
  /** Who agreed to its latest merge. Null before, and for one from before this was kept. */
  mergeYes: MergeYes | null;
  /** The merged task that this one takes back. At most one that isn't cancelled for each. */
  takesBack: Id | null;
  /** Null while the task has no commit, and until they are counted. */
  facts: BranchFacts | null;
  /** Its latest conflict with the base branch. Stays when it is resolved. */
  conflict: TaskConflict | null;
  /** This commit of the base branch is being merged into its folder right now. After a crash, whatever that left is undone first. */
  bringing: Sha | null;
  createdAt: Ms;
  updatedAt: Ms;
}

export interface SessionRecord {
  id: Id;
  projectId: Id;
  taskId: Id | null;
  role: string;
  accountId: Id;
  /** Provider session or thread id. Null until the provider can resume it. */
  providerRef: string | null;
  /** Of the current MCP token. The token itself lives in memory only. */
  tokenHash: string | null;
  title: string;
  /** What a new session for the same work starts from. */
  handoff: Handoff | null;
  /** The provider's running total, needed to work out what one turn cost. */
  costTotalUsd: number;
  /** See `SessionView.context`. */
  context: ContextUse | null;
  /** See `SessionView.skills`. */
  skills: string[];
  /** See `SessionView.todo`. */
  todo: TodoList | null;
  createdAt: Ms;
  endedAt: Ms | null;
  archivedAt: Ms | null;
}

export interface TurnRecord {
  id: Id;
  sessionId: Id;
  prompt: string;
  /** Null for one from before this was kept. */
  setup: TurnSetup | null;
  state: TurnState;
  errorKind: ErrorKind | null;
  /** Why it didn't end ok, readable. */
  reason: string | null;
  costUsd: number | null;
  /** As `TokenUse`. All four are null when the provider didn't say. */
  inputTokens: number | null;
  cachedTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  /** The helper it ran on. What it used is then what that one says. Null: here. */
  machineId: Id | null;
  startedAt: Ms;
  /** When its agent first said or did something. Null when it never did, and for one from before this was kept. */
  firstOutputAt: Ms | null;
  /** How often it called each tool of MINION, and how much text it got back: that is what its conversation carries from then on. */
  toolUse: ToolUse;
  endedAt: Ms | null;
}

export type ToolUse = Record<string, { calls: number; chars: number }>;

export interface MessageRecord extends MessageView {
  /** Unique over all messages. System messages use one made from their cause, such as `gate:<runId>`. */
  idempotencyKey: string;
  /** False: it waits for the next turn instead of causing one. */
  wakes: boolean;
  /** Turns it was given to, counted by `startTurn`. Above 1, the prompt says that it may be a repeat. */
  attempts: number;
}

/** Its tasks are those of the holds that name it, released ones included. */
export interface QuestionRecord extends Omit<QuestionView, 'taskIds'> {
  sessionId: Id;
  /** The turn that asked. */
  turnId: Id;
}

export interface HoldRecord extends HoldView {
  releasedAt: Ms | null;
}

export interface ApprovalRecord {
  id: Id;
  projectId: Id;
  turnId: Id | null;
  taskId: Id | null;
  title: string;
  detail: ApprovalDetail;
  status: ApprovalStatus;
  createdAt: Ms;
  decidedAt: Ms | null;
  /** Left out: the Manager has no part in it. */
  lead?: LeadPart;
  /** When it is declined by itself. Left out: never, or the Manager has it still. */
  ownerUntil?: Ms;
  /** Only with `denied`: nobody answered until then. */
  unanswered?: true;
  /** The helper whose agent asks. Left out: here. */
  machineId?: Id;
}

/**
 * What a project still has to push, one row each. `choice` is a permission that isn't used up yet: null when
 * there is none, set while `state` is `wanted` or `failed`.
 */
export interface PushRecord {
  projectId: Id;
  /** Set when a merge has landed after which something may have to be pushed, and nobody has looked yet. Another one each time. */
  due: Id | null;
  /** Of the current push. Another one each time. */
  id: Id | null;
  choice: PushChoice | null;
  /** button: the owner. request: the owner, on the Manager's request. merge: approved with a merge. auto: "Push by itself". lead: the Manager, for tasks with that permission. */
  by: 'button' | 'request' | 'merge' | 'auto' | 'lead' | null;
  state: 'idle' | 'wanted' | 'failed';
  /** Tries that didn't reach the remote. */
  attempts: number;
  notBefore: Ms | null;
  failure: PushFailure | null;
}

export interface GateRunRecord extends GateRunView {
  logPath: string;
}

export interface ProcessRecord {
  ref: ProcRef;
  owner: ProcOwner;
}

export interface DeviceRecord {
  id: Id;
  name: string;
  kind: DeviceKind;
  tokenHash: string;
  createdAt: Ms;
  lastSeenAt: Ms;
  revokedAt: Ms | null;
}

/** A computer that was paired. Never deleted: finished work shows its name, and its key proves old handovers. */
export interface MachineRecord {
  /** The first 32 digits of `pin`. */
  id: Id;
  /** As it calls itself. See `shownMachineNames`. */
  name: string;
  /** SHA-256 of its public key, in hex. Who shows this key is this computer, and nothing else counts. */
  pin: string;
  /** In base64, DER. */
  publicKey: string;
  /** Where it was reached or says to be, the best first. */
  addresses: string[];
  system: MachineSystem;
  version: string;
  /** What this computer does for it. Only the owner of this one changes it. */
  lending: Lending;
  /** What it last said that it does for this one. Null before the first time. */
  offer: Offer | null;
  pairedAt: Ms;
  lastSeenAt: Ms | null;
  revokedAt: Ms | null;
  /** key_copied: two computers used its key at once. Null while it is linked. */
  revokedWhy: 'unlinked' | 'key_copied' | null;
}

/** An account on a helper, as it says. Counts only for work on that helper, and never changes an account of this computer. */
export interface MachineAccountRecord extends OfferedAccount {
  machineId: Id;
}

/** Something a helper has to delete. Kept until it has confirmed, because it can be away for days. */
export interface ForgetRecord {
  machineId: Id;
  projectId: Id;
  /** Null: the whole project. */
  taskId: Id | null;
  /** That of the main for a project, `runEpoch` for a task. */
  epoch: number;
  /** Of a project. Null for a task. */
  why: 'unshared' | 'removed' | 'moved' | null;
  createdAt: Ms;
}

/** A project that another main shares with this computer. Not one of `ProjectRecord`: nothing here decides about it. */
export interface ProjectCopyRecord {
  machineId: Id;
  projectId: Id;
  name: string;
  mainEpoch: number;
  roles: MachineView['roles'];
  /** Null: nothing of it is on this disk yet. */
  lastUsedAt: Ms | null;
}

/** A conversation that an agent here has for another main. That one only ever names `sessionId`, which is its own. */
export interface LentSessionRecord {
  machineId: Id;
  sessionId: Id;
  projectId: Id;
  taskId: Id;
  accountId: Id;
  providerRef: string;
  createdAt: Ms;
}

/** What a helper was asked to check. */
export interface AskedCheck {
  sha: Sha;
  configHash: string;
  /** By name, in their order. */
  gates: string[];
}

/**
 * One run on a helper. Always looked up by the computer of the connection together with `id`, or one helper could
 * answer for another. The ids of an `in` job are those of the other main and name nothing here.
 */
export interface RemoteJobRecord {
  machineId: Id;
  id: Id;
  /** out: that computer works for this one. in: the other way round. */
  direction: 'out' | 'in';
  projectId: Id;
  /** Null for a check of another main, which names none. */
  taskId: Id | null;
  /** Of a task, once its turn has begun. */
  turnId: Id | null;
  kind: JobKind;
  epoch: number;
  /** What its work was offered with, so that a change of `Lending` can end it. Of a task: its role. */
  role: string | null;
  /** An agent without a sandbox works on it. */
  isFull: boolean;
  /** It has commits of a third computer that nobody has approved. */
  isForeign: boolean;
  /** Of an `in` job: the account here that its agent uses. */
  accountId: Id | null;
  /** Of an `out` check: what it was given out for. With that, the main finds its way back to it after a restart. */
  asked: AskedCheck | null;
  state: RemoteJobState;
  /** The last one of the other side that was dealt with. */
  lastSeq: number;
  /** The last one of this side. */
  sentSeq: number;
  /** When it counts as lost. Null while the connection is there. */
  leaseUntil: Ms | null;
  createdAt: Ms;
  endedAt: Ms | null;
}

export interface HandoverRecord {
  id: Id;
  projectId: Id;
  projectName: string;
  direction: 'out' | 'in';
  machineId: Id;
  state: HandoverState;
  problem: HandoverProblem | null;
  /** The one of the new main. */
  epoch: number;
  /** Of an accepted one that comes in: the folder the owner chose here. */
  rootPath: string | null;
  /** Of all that was handed over. */
  digest: string | null;
  /** Of one that arrived: what the owner still has to look at, as it can't be read from the project. */
  review: Pick<HandoverReview, 'before' | 'missingAccounts'> | null;
  /** When the owner let an arrived project run here. */
  confirmedAt: Ms | null;
  expiresAt: Ms | null;
  createdAt: Ms;
  updatedAt: Ms;
}

/** A change of the main, with its proof. Kept for good, and with the keys, because they can change or be unlinked later. */
export interface ReleaseRecord extends HandoverRelease {
  /** Public key of the main that gave it up. In base64, DER. Null when this computer never knew it. */
  oldKey: string | null;
  /** Of the one that got it. */
  newPin: string | null;
  createdAt: Ms;
}

/** What packages/brain knows about one file. The store keeps `entry` as it is and never looks inside. */
export interface BrainFile {
  path: string;
  entry: unknown;
  /** The words it is found by. */
  words: { path: string; symbols: string; headings: string };
}

/** Waiting messages for one agent. */
export interface Inbox {
  projectId: Id;
  recipient: AgentAddress;
  count: number;
  /**
   * When it may start a turn: at once with an owner message, otherwise the oldest waking
   * message plus MESSAGE_BATCH_MS, and without a task never before the end of the back-off. Null when
   * nothing in it wakes. Worked out from stored times, so a restart neither loses nor restarts
   * the wait.
   */
  wakeAt: Ms | null;
}

// Inputs ------------------------------------------------------------------
// Ids and times always come from the caller, which keeps tests exact.

export type NewProject = Pick<ProjectRecord, 'id' | 'name' | 'rootPath' | 'baseBranch' | 'config' | 'createdAt'> &
  Partial<Pick<ProjectRecord, 'mergePolicy' | 'maxTurnsPerHour'>>;
export type ProjectPatch = Partial<
  Pick<ProjectRecord, 'name' | 'baseBranch' | 'mode' | 'mergePolicy' | 'pushPolicy' | 'leadReviews' | 'freshReview' | 'approvalMode' | 'agentTodos' | 'maxTurnsPerHour' | 'leadPausedReason' | 'leadNotBefore' | 'config' | 'rules' | 'copyFiles' | 'helperGates' | 'runsOn'>
>;

export type NewAccount = Pick<AccountRecord, 'id' | 'alias' | 'provider' | 'auth' | 'homeDir' | 'sandbox' | 'createdAt'> &
  Partial<Pick<AccountRecord, 'maxParallel' | 'monthlyBudgetUsd'>>;
export type AccountPatch = Partial<Omit<AccountRecord, 'id' | 'provider' | 'auth' | 'homeDir' | 'createdAt' | 'removedAt'>>;

export type NewTask = Pick<TaskRecord, 'id' | 'projectId' | 'role' | 'title' | 'brief' | 'acceptance' | 'createdAt'> &
  Partial<Pick<TaskRecord, 'kind' | 'priority' | 'dependsOn' | 'model' | 'effort' | 'planAfter' | 'leadReviews' | 'takesBack' | 'backlog' | 'runsOn'>> & {
    /** Left out: the owner. Only counted for `isGoalOver`, not kept with the task. */
    createdBy?: 'owner' | 'lead';
    /** Stored with the task. Their files are written before. */
    pictures?: PictureView[];
  };
/** Not the state and its counters: those only change through `applyTransition`. */
export type TaskPatch = Partial<
  Pick<
    TaskRecord,
    | 'title'
    | 'model'
    | 'effort'
    | 'leadReviews'
    | 'mayPush'
    | 'brief'
    | 'acceptance'
    | 'priority'
    | 'backlog'
    | 'clearedAt'
    | 'notBefore'
    | 'branch'
    | 'worktree'
    | 'baseSha'
    | 'headSha'
    | 'submission'
    | 'mergeSha'
    | 'mergeBaseSha'
    | 'stackSha'
    | 'stackBaseSha'
    | 'stackTopSha'
    | 'setbacks'
    | 'flags'
    | 'handoff'
    | 'progressNote'
    | 'lastError'
    | 'machineId'
    | 'runsOn'
    | 'runEpoch'
    | 'fromHelper'
    | 'mergeYes'
    | 'facts'
    | 'conflict'
    | 'bringing'
  >
>;

export type NewSession = Pick<SessionRecord, 'id' | 'projectId' | 'taskId' | 'role' | 'accountId' | 'title' | 'createdAt'>;
export type SessionPatch = Partial<
  Pick<SessionRecord, 'title' | 'accountId' | 'providerRef' | 'tokenHash' | 'handoff' | 'costTotalUsd' | 'context' | 'skills' | 'todo' | 'endedAt' | 'archivedAt'>
>;

export type NewMessage = Omit<MessageRecord, 'deliveredTurn' | 'attempts' | 'passed' | 'pictures'> & { pictures?: PictureView[] };
export type NewQuestion = Omit<QuestionRecord, 'answer' | 'answeredAt' | 'askedRole' | 'context' | 'multiple'> & Partial<Pick<QuestionRecord, 'askedRole' | 'context' | 'multiple'>>;
export type NewHold = Omit<HoldRecord, 'releasedAt'>;
export type NewApproval = Omit<ApprovalRecord, 'status' | 'decidedAt' | 'unanswered'>;
export type NewGateRun = Omit<GateRunRecord, 'status' | 'exitCode' | 'endedAt'>;
export type NewDevice = Omit<DeviceRecord, 'lastSeenAt' | 'revokedAt'>;

export type NewMachine = Pick<MachineRecord, 'id' | 'name' | 'pin' | 'publicKey' | 'addresses' | 'system' | 'version' | 'pairedAt'>;
export type MachinePatch = Partial<Pick<MachineRecord, 'name' | 'addresses' | 'system' | 'version' | 'lending' | 'offer' | 'lastSeenAt'>>;
export type NewRemoteJob = Pick<RemoteJobRecord, 'machineId' | 'id' | 'direction' | 'projectId' | 'taskId' | 'kind' | 'epoch' | 'createdAt'> &
  Partial<Pick<RemoteJobRecord, 'role' | 'isFull' | 'isForeign' | 'accountId' | 'asked'>>;
export type RemoteJobPatch = Partial<Pick<RemoteJobRecord, 'turnId' | 'lastSeq' | 'sentSeq' | 'leaseUntil'>> & { state?: 'running' };
export type NewHandover = Pick<HandoverRecord, 'id' | 'projectId' | 'projectName' | 'direction' | 'machineId' | 'epoch' | 'expiresAt' | 'createdAt'>;
export type HandoverPatch = Partial<Pick<HandoverRecord, 'state' | 'problem' | 'rootPath' | 'digest' | 'review' | 'confirmedAt' | 'expiresAt'>>;

/** What the rows of a project that moves away need and the database doesn't know. */
export interface Departure {
  /** The new main. */
  to: Id;
  /** Ends the conversations that are still open, for the copy that moves. */
  at: Ms;
  /** What the next conversation of these sessions starts from. */
  handoffs: ReadonlyMap<Id, Handoff>;
  /** See `accountKeySchema`. */
  accountKeyOf(account: AccountRecord): string | null;
  /** Whether their files are still there. */
  hasPicture(id: Id): boolean;
  hasLog(logPath: string): boolean;
}

/** What a project that arrives gets on this computer, instead of what the rows could claim. */
export interface Arrival {
  projectId: Id;
  /** The old main. */
  machineId: Id;
  epoch: number;
  /** Free here. */
  name: string;
  rootPath: string;
  config: ProjectConfigSummary;
  at: Ms;
  newId(): Id;
  /** The account of this computer with that key. */
  accountOf(accountKey: string): Id | null;
  /** The id that its file has here. Null when it isn't kept. */
  pictureOf(id: Id): Id | null;
  runOf(id: Id): { id: Id; logPath: string };
}

/** What the scheduler needs to know that isn't in the database. */
export interface MachineLimits {
  leadSlots: number;
  workerSlots: number;
  resourceBlock: WaitReason | null;
  /** The helpers that are connected and run the same version, with what they lend now. Left out: none. */
  helpers?: ReadonlyMap<Id, Offer>;
  /** Why the others can't take a task now. One that is in neither is offline. */
  away?: ReadonlyMap<Id, AwayReason>;
}

export interface EmitInput<K extends EventType> {
  type: K;
  payload: EventMap[K];
  at: Ms;
  projectId: Id | null;
  /** Required for everything that belongs in a transcript, or the timeline won't show it. */
  sessionId?: Id | null;
}

// Repositories ------------------------------------------------------------

/** A picture as it is stored. Its file is named after its id. */
export interface PictureRecord extends Omit<PictureView, 'video'> {
  projectId: Id;
  /** What it was attached to: one of the two. */
  messageId: Id | null;
  taskId: Id | null;
  /** The session whose conversation has it, so that it isn't sent to the agent again. */
  givenSession: Id | null;
  /** Turns it was part of that the provider refused because of a picture. */
  failures: number;
  /** It is a sheet of this video, with these moments of it in milliseconds. */
  videoId: Id | null;
  moments: number[] | null;
}

/** The file of a video that the owner attached. It is named after its id. It stays for as long as a message or a task has a sheet of it. */
export interface VideoRecord {
  id: Id;
  projectId: Id;
  type: VideoType;
  bytes: number;
  createdAt: Ms;
  /** What the page found out about it. Null until it is sent with a message or a task. */
  facts: { durationMs: number; width: number; height: number; everyMs: number } | null;
}

/** The copy of a picture that an agent looked at. Its file is named after its id, among those of the others. */
export interface SeenPictureRecord extends PictureView {
  projectId: Id;
  sessionId: Id;
  createdAt: Ms;
}

/**
 * Lookups by id return null when there is no such row. Lists are in a stable order, oldest
 * first unless noted. Records of removed projects and accounts are found by id only.
 */
export interface Reader {
  project(id: Id): ProjectRecord | null;
  /** Also finds a removed project, so that adding the folder again can restore it. */
  projectByPath(rootPath: string): ProjectRecord | null;
  projects(): ProjectRecord[];
  projectView(id: Id): ProjectView | null;

  account(id: Id): AccountRecord | null;
  accountByIdentity(provider: ProviderId, auth: AuthKind, identity: string): AccountRecord | null;
  accounts(): AccountRecord[];
  accountView(id: Id): AccountView | null;
  accountViews(): AccountView[];
  quotaReadings(accountId: Id): QuotaReading[];

  /** Bindings by rank. */
  role(projectId: Id, name: string): Role | null;
  /** The team, so without OWN_ROLES. */
  roles(projectId: Id): Role[];

  task(id: Id): TaskRecord | null;
  /** Highest priority first, then oldest. */
  tasks(filter: { projectId?: Id; states?: readonly TaskState[] }): TaskRecord[];
  /** Tasks that directly depend on this one. */
  dependents(taskId: Id): Id[];
  /**
   * No task of the Manager is open any more, and the Manager has created two or more for this goal.
   * Asked right after a task has ended, it says whether that was the last one of a goal with several
   * tasks. A new goal begins when the owner writes to the Manager while no task is open. A task
   * that the owner makes after its end doesn't. Tasks of roles that report to the owner don't count.
   */
  isGoalOver(projectId: Id): boolean;
  taskView(id: Id): TaskView | null;
  taskDetail(id: Id): TaskDetail | null;

  session(id: Id): SessionRecord | null;
  openLeadSession(projectId: Id): SessionRecord | null;
  /** The conversation with a role that has no task, so none of its workers. For `lead` the same as above. */
  openRoleSession(projectId: Id, role: string): SessionRecord | null;
  /** The open one, else the one that ended last, archived or not: a new session starts from its handoff. */
  lastLeadSession(projectId: Id): SessionRecord | null;
  lastRoleSession(projectId: Id, role: string): SessionRecord | null;
  openTaskSession(taskId: Id): SessionRecord | null;
  sessionByTokenHash(tokenHash: string): SessionRecord | null;
  sessionView(id: Id): SessionView | null;
  /** Newest first. `query` matches the title and the text of its messages. */
  sessionViews(filter: { projectId: Id; archived: boolean; query?: string }): SessionView[];

  turn(id: Id): TurnRecord | null;
  runningTurns(filter?: { accountId?: Id; projectId?: Id }): TurnRecord[];
  runningTurn(sessionId: Id): TurnRecord | null;
  toolOutput(turnId: Id, callId: string): { text: string; isCut: boolean } | null;
  lastTurn(sessionId: Id): TurnRecord | null;
  /** Lead turns since the last owner message, task state change or `lead.resumed` event, for the loop limit. Without those of `roleAnswersInARow`. */
  leadTurnsInARow(projectId: Id): number;
  /** The lead turns since then that were started only by answers to its own `ask_role`. */
  roleAnswersInARow(projectId: Id): number;
  /** With nothing set for a role that nobody has asked anything yet. */
  roleChat(projectId: Id, role: string): RoleChat;
  /** Cost of the account's turns since then, for monthly budgets. */
  spentUsd(accountId: Id, since: Ms): number;
  /**
   * The tokens of the project's ended turns, by who ran them, in all and by goal. A goal begins when the owner
   * writes to the Manager while no task of the goal before is open and it has had one, so what was said before
   * the first task belongs to it. To it belong the tasks the Manager creates for it, the Manager's turns for it,
   * and the turns that a question of one of these sets off. The rest is part of no goal.
   */
  projectUsage(projectId: Id): ProjectUsage;

  message(id: Id): MessageRecord | null;
  messageByKey(idempotencyKey: string): MessageRecord | null;
  /** What this turn was given to read. */
  turnMessages(turnId: Id): MessageRecord[];
  /** Undelivered messages for one agent. */
  pendingMessages(projectId: Id, recipient: AgentAddress): MessageRecord[];
  /** Every agent that has something waiting. */
  inboxes(): Inbox[];

  /** Null also for one of a removed project. */
  picture(id: Id): PictureRecord | null;
  /** Those of these messages and tasks, in the order in which they were attached. */
  pictures(ownerIds: readonly Id[]): PictureRecord[];
  /** Null also for one of a removed project. */
  video(id: Id): VideoRecord | null;
  /** The sheets of its overview, in order, as they came with its first message or task. */
  videoSheets(id: Id): PictureRecord[];
  /** Those that this session was given, with its task or with a message. */
  sessionVideos(sessionId: Id): VideoRecord[];
  videoIds(): Id[];
  /** Null also for one of a removed project. */
  seenPicture(id: Id): SeenPictureRecord | null;
  /** Every one that is stored, seen ones too, to know which files can go. */
  pictureIds(): Id[];

  question(id: Id): QuestionRecord | null;
  questionView(id: Id): QuestionView | null;
  openQuestions(filter: { projectId?: Id; audience?: 'owner' | 'lead'; sessionId?: Id }): QuestionRecord[];
  /** Asked in this turn, answered or not: an answer can come before the turn that asked has ended. */
  turnQuestions(turnId: Id): QuestionRecord[];

  hold(id: Id): HoldRecord | null;
  /**
   * Not released and not past their expiry at `now`. With `taskId`, project-wide ones too.
   */
  activeHolds(filter: { projectId?: Id; taskId?: Id; questionId?: Id }, now: Ms): HoldRecord[];
  /** Past their expiry but not released yet: the daemon releases them and says so. */
  expiredHolds(now: Ms): HoldRecord[];

  approval(id: Id): ApprovalRecord | null;
  /** What was decided and merged in a project since then, without what the owner decided about requests. */
  away(projectId: Id, since: Ms): Away;
  pendingApprovals(filter: { projectId?: Id; turnId?: Id; taskId?: Id }): ApprovalRecord[];
  /** An allowed merge approval for exactly this commit. */
  mergeApproval(taskId: Id, headSha: Sha): ApprovalRecord | null;
  /** What the owner saw when they approved this commit with "Approve and push". Null without that wish, and when the approval doesn't count any more. */
  pushWish(taskId: Id, headSha: Sha): PushChoice | null;
  /** Never null: a project without a row has nothing to push. */
  push(projectId: Id): PushRecord;

  /** Newest first. */
  commandRules(projectId: Id): CommandRule[];
  /** Every part compared exactly, also upper and lower case. */
  isCommandAllowed(projectId: Id, command: RememberedCommand): boolean;
  commandRule(id: Id): CommandRule | null;

  gateRun(id: Id): GateRunRecord | null;
  gateRuns(filter: { taskId: Id; sha?: Sha; phase?: GatePhase; configHash?: string }): GateRunRecord[];
  runningGateRuns(): GateRunRecord[];

  processes(): ProcessRecord[];

  note(id: Id): Note | null;
  /** Pinned first, then newest. Null: those for all projects, proposals included. */
  notes(projectId: Id | null): Note[];

  brainStatus(projectId: Id): BrainStatus;
  /** Every indexed file, by path. */
  brainEntries(projectId: Id): { path: string; entry: unknown }[];
  /** `match` is an FTS5 query made by packages/brain. Best first; a lower `score` is better. */
  searchBrain(projectId: Id, match: string, limit: number): { path: string; entry: unknown; score: number }[];

  /** Complete, with defaults for whatever was never saved. */
  settings(): Settings;

  toolCallResult(sessionId: Id, key: string): { result: unknown } | null;

  device(id: Id): DeviceRecord | null;
  /** Revoked ones too. */
  devices(): DeviceRecord[];
  /** Null for a revoked device. */
  deviceByTokenHash(tokenHash: string): DeviceRecord | null;

  /** Unlinked ones too. */
  machine(id: Id): MachineRecord | null;
  /** By the key it shows. Null for one that is no longer linked. */
  machineByPin(pin: string): MachineRecord | null;
  /** All that were ever paired, unlinked ones last. */
  machines(): MachineRecord[];
  machineAccounts(machineId: Id): MachineAccountRecord[];
  /** The helpers of a project. */
  projectHelpers(projectId: Id): ProjectHelper[];
  /** The projects that this helper may work for. */
  sharedProjects(machineId: Id): Id[];
  /** What it still has to delete, the oldest first. */
  forgets(machineId: Id): ForgetRecord[];
  /** Both ids together, always: an id alone could be of another computer's job. */
  remoteJob(machineId: Id, id: Id): RemoteJobRecord | null;
  openRemoteJobs(filter?: { machineId?: Id; direction?: 'out' | 'in'; projectId?: Id; taskId?: Id }): RemoteJobRecord[];
  projectCopies(machineId?: Id): ProjectCopyRecord[];
  lentSession(machineId: Id, sessionId: Id): LentSessionRecord | null;
  handover(id: Id): HandoverRecord | null;
  /** Newest first. `open`: only those that are neither done nor cancelled. */
  handovers(filter?: { projectId?: Id; machineId?: Id; open?: boolean }): HandoverRecord[];
  /** The first change of the main first. */
  releases(projectId: Id): ReleaseRecord[];
  /** Everything that moves with a project, as it is at this moment. What a row refers to comes before it. Never an approval, a token or a path. */
  departing(projectId: Id, departure: Departure, each: (row: HandoverRow) => void): void;

  /** Events after `after`, without gaps. */
  events(after: number, limit: number): StoredEvent[];
  latestSeq(): number;
  /** Events up to here may be incomplete: a client with a lower `after` must resync. 0 when nothing was pruned. */
  replayFloor(): number;
  /**
   * Transcript of one session, from its events with the current state of each row.
   * Text pieces are joined with `applyTurnText`. A message is in the transcript of its own
   * session and in that of the session that read it, both times at its `message.created` event.
   */
  timeline(sessionId: Id, page: { before?: number; limit: number }): TimelinePage;

  /** See SchedulerInput for what it contains. A lead has something to read when a waiting message wakes it. */
  schedulerInput(now: Ms, machine: MachineLimits): SchedulerInput;
  overview(now: Ms): Overview;
  snapshot(projectId: Id, now: Ms): ProjectSnapshot | null;
}

/**
 * Changes rows and nothing else. The caller emits the matching events in the same transaction,
 * with views read after the change. Throws OrcError: `not_found` for an unknown id, `conflict`
 * for a duplicate, and the codes named below.
 */
export interface Writer extends Reader {
  /**
   * Also creates the `lead` role from TEAM_TEMPLATE, without accounts. When this folder was removed
   * earlier, restores that row with its roles, tasks and history instead, with the approval mode `ask`.
   * Returns the id in use.
   */
  createProject(project: NewProject): Id;
  updateProject(id: Id, patch: ProjectPatch): void;
  /** Also stops sharing it. Its helpers have to delete their copy. */
  archiveProject(id: Id, at: Ms): void;
  /** `rule_broken` for an older epoch: who has given a project up must not get it back by mistake. */
  setProjectMain(id: Id, main: { state: MainState; machineId: Id | null; epoch: number }): void;
  /** Another computer decides about it now. Stops sharing it, and its helpers have to delete their copy, see `moved`. What was to run on them runs as usual again. `epoch`: that of the main so far. */
  releaseHelpers(id: Id, epoch: number, at: Ms): void;
  /**
   * Replaces the helpers of a project. One that is left out gets a `forget`, and no task is chosen for it any more. `rule_broken` for a project that this computer
   * isn't the main of, and for a computer that is no longer linked.
   */
  setProjectHelpers(projectId: Id, helpers: readonly ProjectHelper[], at: Ms): void;
  /** False when nothing changed, so that `lead.wait` is only sent for a change. */
  setLeadWait(projectId: Id, reasons: WaitReason[]): boolean;
  /** `not_found` for an unknown role, `rule_broken` for the lead. Taking a pause away restarts the loop limit. */
  updateRoleChat(projectId: Id, role: string, patch: Partial<Pick<RoleChat, 'pausedReason' | 'notBefore'>>): void;
  /** As `setLeadWait`. */
  setRoleWait(projectId: Id, role: string, reasons: WaitReason[]): boolean;

  createAccount(account: NewAccount): void;
  /** `conflict` for a second sign-in at the same provider, or an identity that is already added. */
  updateAccount(id: Id, patch: AccountPatch): void;
  /** Keeps the row for old sessions and drops its bindings. `busy` while a turn runs. */
  removeAccount(id: Id, at: Ms): void;
  /** Replaces the readings with the same labels. An unknown `usedPct` never overwrites a known one that still applies. */
  saveQuota(accountId: Id, readings: QuotaReading[]): void;

  /** Replaces the bindings as a whole. `rule_broken` for two subscriptions or two keys of one provider. */
  saveRole(projectId: Id, name: string, role: RoleInput): void;
  /** `conflict` while tasks use the role. Nobody can ask it any more. Its unread messages and the handoffs of its conversation go with it. */
  deleteRole(projectId: Id, name: string): void;

  /**
   * `dependency_cycle`; `not_found` for an unknown role or dependency; `rule_broken` for a role
   * that can't write, whose tasks could never be merged, or a dependency in another project.
   */
  createTask(task: NewTask): void;
  updateTask(id: Id, patch: TaskPatch, at: Ms): void;
  /** Replaces the list. `dependency_cycle` as above, `conflict` unless the task is `ready`. */
  setTaskDependencies(id: Id, dependsOn: Id[], at: Ms): void;
  /** Stores the result of a Transition. `conflict` when the task is no longer in state `from`. */
  applyTransition(id: Id, from: TaskState, next: TaskCore, at: Ms): void;
  /** Commits of a helper are on its branch now, and nobody has approved them. */
  addTaskMaker(id: Id, machineId: Id, at: Ms): void;
  /** False when nothing changed. `conflict` unless the task waits for an agent (`ready`) or a check (`verifying`, `merging`). */
  setTaskWait(id: Id, reasons: WaitReason[], until: Ms | null): boolean;

  /** `conflict` when the task, the lead, or the conversation with this role already has an open session. */
  createSession(session: NewSession): void;
  updateSession(id: Id, patch: SessionPatch): void;
  /** At startup: tokens from before are gone from memory and must stop working. */
  clearSessionTokens(): void;

  /** Marks the messages as delivered. `conflict` when the session already has a running turn. */
  startTurn(turn: { id: Id; sessionId: Id; prompt: string; setup?: TurnSetup; startedAt: Ms; messageIds: Id[]; /** Left out: here. */ machineId?: Id }): void;
  /** What the provider really uses for this turn. False when that was known. */
  reportSetup(turnId: Id, reported: ReportedSetup): boolean;
  /** Its first output. Later ones change nothing. */
  turnAnswered(id: Id, at: Ms): void;
  /** A call of one of MINION's tools, and how long its answer was. */
  countToolUse(id: Id, tool: string, chars: number): void;
  /** Any outcome but `ok` returns the turn's messages to the inbox. Returns their ids. */
  endTurn(id: Id, end: { outcome: TurnOutcome; errorKind?: ErrorKind; reason?: string; costUsd?: number; usage?: TokenUse; at: Ms }): Id[];

  /** A repeated key changes nothing and returns the first message with `created: false`. */
  createMessage(message: NewMessage): { message: MessageRecord; created: boolean };
  /** Replaces its text, keeps these of its pictures and adds others. `expired` unless `isEditable`. */
  editMessage(id: Id, change: { body: string; keepPictures: readonly Id[]; pictures: readonly PictureView[] }): MessageRecord;
  /** Takes it back unless a turn has read it. */
  withdrawMessage(key: string): void;

  /**
   * Notes the goals that have come to their end since the last call, and returns their projects. A goal is
   * that of `projectUsage`. It is done when one of its tasks brought a result and none is open, and the
   * Manager has nothing left to do or to ask about it: no running turn, no message that wakes it, no open
   * question of the goal. Each goal is noted once.
   */
  finishGoals(): Id[];

  /** The conversation of this session has them now. */
  picturesGiven(ids: readonly Id[], sessionId: Id): void;
  /** A turn with them was refused because of a picture. */
  picturesFailed(ids: readonly Id[]): void;

  /** Its file is there. */
  saveVideo(video: Omit<VideoRecord, 'facts'>): void;
  /** Only the first time. */
  describeVideo(id: Id, facts: NonNullable<VideoRecord['facts']>): void;
  /** Forgets those that no message and no task has a sheet of, and that came before `before`. */
  dropVideos(before: Ms): void;
  /** Only when no message and no task has a sheet of it. */
  discardVideo(id: Id): void;
  saveSeenPicture(picture: SeenPictureRecord): void;
  /** Forgets those from before `before`, and then the oldest ones until the rest has `maxBytes` at most. */
  dropSeenPictures(limits: { before: Ms; maxBytes: number }): void;

  createQuestion(question: NewQuestion): void;
  /** `conflict` when it already has an answer. */
  answerQuestion(id: Id, answer: string, at: Ms): void;
  /** A question to the Manager becomes one to the owner, and so do its holds. */
  passQuestionToOwner(id: Id): void;

  createHold(hold: NewHold): void;
  /** False when it was already released. */
  releaseHold(id: Id, at: Ms): boolean;

  createApproval(approval: NewApproval): void;
  /** False when it is no longer pending. The first decision stands. */
  resolveApproval(id: Id, status: Exclude<ApprovalStatus, 'pending'>, at: Ms, how?: Partial<Pick<ApprovalRecord, 'lead' | 'unanswered'>>): boolean;
  /** The Manager leaves an open request to the owner, who has until `ownerUntil`. */
  leaveApproval(id: Id, lead: LeadPart & { did: 'passed_on' | 'no_answer' }, ownerUntil: Ms): void;
  /** For an allowed merge approval. Null: the wish was fulfilled or replaced by a request of its own. */
  setPushWish(approvalId: Id, choice: PushChoice | null): void;
  savePush(projectId: Id, patch: Partial<Omit<PushRecord, 'projectId'>>): void;

  /** Changes nothing when the project has the same one already. */
  addCommandRule(rule: CommandRule): void;
  /** `not_found` for an unknown one. */
  deleteCommandRule(id: Id): void;

  startGateRun(run: NewGateRun): void;
  finishGateRun(id: Id, end: { status: Exclude<GateStatus, 'running'>; exitCode: number | null; at: Ms }): void;

  /**
   * Counts one more start failure with the same `signature` on this account and model, and starts
   * again at 1 for another one. True when this one reached MAX_START_FAILURES and blocked it.
   */
  countStartFailure(accountId: Id, model: string | null, failure: { signature: string; reason: string; at: Ms }): boolean;
  /** After a turn that really started, for that model. Without a model argument: all, because the owner said so. */
  clearStartFailures(accountId: Id, model?: string | null): void;

  /** `rule_broken` when the project, or the notes for all projects, already have MAX_NOTES, or too many that wait for the owner. */
  createNote(note: Note): void;
  /** Also brings a retired one back, and with a new text it is no longer outdated. */
  updateNote(id: Id, patch: { text?: string; author?: Note['author']; files?: string[]; pinned?: boolean; approved?: true }, at: Ms): void;
  /** Gives a waiting message to a turn that runs. `conflict` when another turn has it, or this one is over. */
  passMessage(id: Id, turnId: Id): void;
  /** What became of it. `refused`: it waits again, as if nobody had tried. Changes nothing when it isn't with this turn any more: false. */
  messagePassed(id: Id, turnId: Id, became: 'read' | 'refused'): boolean;
  saveToolOutput(output: { turnId: Id; callId: string; text: string; isCut: boolean; at: Ms }): void;
  pruneToolOutputs(before: Ms): void;

  /** What happens to notes without anybody changing them. */
  markNotes(ids: readonly Id[], mark: { usedAt: Ms } | { retiredAt: Ms } | { isOutdated: true }): void;
  deleteNote(id: Id): void;

  saveBrainStatus(projectId: Id, status: BrainStatus): void;
  saveBrainFiles(projectId: Id, change: { changed: readonly BrainFile[]; removed: readonly string[] }): void;

  saveProcess(process: ProcessRecord): void;
  deleteProcess(ref: ProcRef): void;

  saveSettings(patch: SettingsPatch): void;
  /** The first result for a key stays. */
  saveToolCall(sessionId: Id, key: string, result: unknown): void;

  createDevice(device: NewDevice): void;
  touchDevice(id: Id, at: Ms): void;
  /** False when it was already revoked. */
  revokeDevice(id: Id, at: Ms): boolean;

  /** One that was unlinked before comes back under its old name for finished work, but with nothing lent or shared. `conflict` while it is linked. */
  pairMachine(machine: NewMachine): void;
  updateMachine(id: Id, patch: MachinePatch): void;
  /**
   * Ends the link, and with it its jobs in both directions, what is lent and shared, the choice of it for tasks, and what it said about its accounts. What its
   * lost jobs mean for their tasks is up to the caller. False when it was unlinked already.
   */
  revokeMachine(id: Id, why: 'unlinked' | 'key_copied', at: Ms): boolean;
  /** Replaces all of them. */
  saveMachineAccounts(machineId: Id, accounts: readonly OfferedAccount[]): void;
  /** A newer one for the same thing takes the place of the older one. */
  addForget(forget: ForgetRecord): void;
  /** It has deleted that. Says nothing about a newer request. */
  confirmForget(forget: Pick<ForgetRecord, 'machineId' | 'projectId' | 'taskId' | 'epoch'>): void;

  /** `conflict` when a helper already works on this task. */
  createRemoteJob(job: NewRemoteJob): void;
  /** `conflict` once it has ended, and for a `seq` that goes back. */
  updateRemoteJob(machineId: Id, id: Id, patch: RemoteJobPatch): void;
  /** False when it had ended already. The first end stands. */
  endRemoteJob(machineId: Id, id: Id, state: 'done' | 'lost' | 'cancelled', at: Ms): boolean;

  saveProjectCopy(copy: ProjectCopyRecord): void;
  /** With its conversations. */
  deleteProjectCopy(machineId: Id, projectId: Id): void;
  saveLentSession(session: LentSessionRecord): void;
  /** Those of one task, or of all of them. */
  deleteLentSessions(filter: { machineId: Id; projectId: Id; taskId?: Id }): void;

  /** `conflict` while another one of this project goes on. */
  createHandover(handover: NewHandover): void;
  /** `illegal_transition` for a step that HANDOVER_NEXT doesn't name. */
  updateHandover(id: Id, patch: HandoverPatch, at: Ms): void;
  /** Saved again, it stays as it was. */
  saveRelease(release: ReleaseRecord): void;
  /**
   * Stores a project that came from another computer, as `arrived`. In place of the copy to read that this computer may have of it, and
   * `conflict` when it has more than that. The caller has checked the rows, see `createRowCheck`. Raises `replayFloor`.
   */
  importProject(rows: Iterable<HandoverRow>, arrival: Arrival): void;

  /** Returns the event's seq. Refuses a payload that doesn't match its schema. */
  emit<K extends EventType>(event: EmitInput<K>): number;
  /**
   * Deletes the text pieces of turns that ended before this, for blocks with a final text, and
   * raises `replayFloor`. The first piece of a block stays, because it gives the timeline row its
   * `seq`. Returns how many were deleted.
   */
  pruneTextPieces(endedBefore: Ms): number;
}

/** The only access to the database. Everything is synchronous. */
export interface Store {
  /**
   * One transaction: all of it is stored, or nothing when `fn` throws. The writer stops
   * working when `fn` returns, transactions don't nest, and an async `fn` doesn't compile,
   * because it would commit before its work is done.
   */
  tx<T>(fn: (writer: Writer) => T & (T extends PromiseLike<unknown> ? never : unknown)): T;
  readonly read: Reader;
  /** Called after commit with the events of one transaction, in seq order. A failing subscriber affects nobody else. */
  subscribe(callback: (events: StoredEvent[]) => void): () => void;
  /** Identifies this database. A new or restored file has another one. */
  readonly epoch: string;
  close(): void;
}

