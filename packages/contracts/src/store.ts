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
import type { ApprovalDetail } from './approval.ts';
import type { CommandRule, RememberedCommand } from './commands.ts';
import type { EventMap, EventType, StoredEvent } from './events.ts';
import type { ReviewFlag } from './gates.ts';
import type { Handoff } from './handoff.ts';
import type { ProcOwner, ProcRef } from './platform.ts';
import type { QuotaReading } from './quota.ts';
import type { ModelInfo, ReportedSetup, TurnSetup } from './models.ts';
import type { PictureView } from './pictures.ts';
import type { PushChoice, PushFailure } from './push.ts';
import type { Role, RoleInput } from './roles.ts';
import type { SchedulerInput, WaitReason } from './scheduler.ts';
import type { Settings, SettingsPatch } from './settings.ts';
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
  approvalMode: ApprovalMode;
  maxTurnsPerHour: number;
  leadPausedReason: string | null;
  leadWait: WaitReason[];
  /** Back-off after an overload. Also holds back owner messages. */
  leadNotBefore: Ms | null;
  config: ProjectConfigSummary;
  /** For every role. Not in the view, because views travel with every change. */
  rules: string;
  copyFiles: string[];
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
  priority: number;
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
  startedAt: Ms;
  endedAt: Ms | null;
}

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
  Pick<ProjectRecord, 'name' | 'baseBranch' | 'mode' | 'mergePolicy' | 'pushPolicy' | 'leadReviews' | 'approvalMode' | 'maxTurnsPerHour' | 'leadPausedReason' | 'leadNotBefore' | 'config' | 'rules' | 'copyFiles'>
>;

export type NewAccount = Pick<AccountRecord, 'id' | 'alias' | 'provider' | 'auth' | 'homeDir' | 'sandbox' | 'createdAt'> &
  Partial<Pick<AccountRecord, 'maxParallel' | 'monthlyBudgetUsd'>>;
export type AccountPatch = Partial<Omit<AccountRecord, 'id' | 'provider' | 'auth' | 'homeDir' | 'createdAt' | 'removedAt'>>;

export type NewTask = Pick<TaskRecord, 'id' | 'projectId' | 'role' | 'title' | 'brief' | 'acceptance' | 'createdAt'> &
  Partial<Pick<TaskRecord, 'kind' | 'priority' | 'dependsOn' | 'model' | 'effort' | 'planAfter' | 'leadReviews'>> & {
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
  >
>;

export type NewSession = Pick<SessionRecord, 'id' | 'projectId' | 'taskId' | 'role' | 'accountId' | 'title' | 'createdAt'>;
export type SessionPatch = Partial<
  Pick<SessionRecord, 'title' | 'accountId' | 'providerRef' | 'tokenHash' | 'handoff' | 'costTotalUsd' | 'context' | 'skills' | 'endedAt' | 'archivedAt'>
>;

export type NewMessage = Omit<MessageRecord, 'deliveredTurn' | 'attempts'>;
export type NewQuestion = Omit<QuestionRecord, 'answer' | 'answeredAt' | 'askedRole' | 'context' | 'multiple'> & Partial<Pick<QuestionRecord, 'askedRole' | 'context' | 'multiple'>>;
export type NewHold = Omit<HoldRecord, 'releasedAt'>;
export type NewApproval = Omit<ApprovalRecord, 'status' | 'decidedAt'>;
export type NewGateRun = Omit<GateRunRecord, 'status' | 'exitCode' | 'endedAt'>;
export type NewDevice = Omit<DeviceRecord, 'lastSeenAt' | 'revokedAt'>;

/** What the scheduler needs to know that isn't in the database. */
export interface MachineLimits {
  leadSlots: number;
  workerSlots: number;
  resourceBlock: WaitReason | null;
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
export interface PictureRecord extends PictureView {
  projectId: Id;
  /** What it was attached to: one of the two. */
  messageId: Id | null;
  taskId: Id | null;
  /** The session whose conversation has it, so that it isn't sent to the agent again. */
  givenSession: Id | null;
  /** Turns it was part of that the provider refused because of a picture. */
  failures: number;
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
  /** The team, so without DIRECT_ROLE. */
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
  /** Undelivered messages for one agent. */
  pendingMessages(projectId: Id, recipient: AgentAddress): MessageRecord[];
  /** Every agent that has something waiting. */
  inboxes(): Inbox[];

  /** Null also for one of a removed project. */
  picture(id: Id): PictureRecord | null;
  /** Those of these messages and tasks, in the order in which they were attached. */
  pictures(ownerIds: readonly Id[]): PictureRecord[];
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
  archiveProject(id: Id, at: Ms): void;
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
  /** False when nothing changed. `conflict` unless the task waits for an agent (`ready`) or a check (`verifying`, `merging`). */
  setTaskWait(id: Id, reasons: WaitReason[], until: Ms | null): boolean;

  /** `conflict` when the task, the lead, or the conversation with this role already has an open session. */
  createSession(session: NewSession): void;
  updateSession(id: Id, patch: SessionPatch): void;
  /** At startup: tokens from before are gone from memory and must stop working. */
  clearSessionTokens(): void;

  /** Marks the messages as delivered. `conflict` when the session already has a running turn. */
  startTurn(turn: { id: Id; sessionId: Id; prompt: string; setup?: TurnSetup; startedAt: Ms; messageIds: Id[] }): void;
  /** What the provider really uses for this turn. False when that was known. */
  reportSetup(turnId: Id, reported: ReportedSetup): boolean;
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
  resolveApproval(id: Id, status: Exclude<ApprovalStatus, 'pending'>, at: Ms): boolean;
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

  /** `rule_broken` when the project, or the notes for all projects, already have MAX_NOTES. */
  createNote(note: Note): void;
  updateNote(id: Id, patch: { text?: string; pinned?: boolean; approved?: true }, at: Ms): void;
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

