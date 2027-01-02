// Contract views with sensible defaults, for tests only. Nothing the app ships imports this.
import {
  DEFAULT_LENDING,
  type AccountView,
  type ApprovalView,
  type EffortLevel,
  type EventMap,
  type EventType,
  type GateRunView,
  type GroupUsage,
  type HandoverView,
  type HoldView,
  type LentWork,
  type LentWorkPage,
  type LinkState,
  type MachineLoad,
  type MachineView,
  type MessageView,
  type ModelInfo,
  type Note,
  type Offer,
  type Overview,
  type ProjectSnapshot,
  type ProjectView,
  type PushView,
  type QuestionView,
  type Role,
  type RouteResponse,
  type SessionView,
  type SetupView,
  type StoredEvent,
  type SystemView,
  type TaskView,
  type TimelineItem,
} from '@orc/contracts';

export const T0 = 1_800_000_000_000;

export const groupUsage = (o: Partial<GroupUsage> = {}): GroupUsage => ({
  group: 'lead',
  turns: 1,
  unreported: 0,
  usage: { inputTokens: 1000, cachedTokens: 9000, cacheWriteTokens: 200, outputTokens: 300 },
  ...o,
});

export const project = (o: Partial<ProjectView> = {}): ProjectView => ({
  id: 'p1',
  name: 'demo',
  rootPath: 'C:/code/demo',
  baseBranch: 'main',
  mode: 'team',
  mergePolicy: 'manual',
  pushPolicy: 'ask',
  leadReviews: true,
  freshReview: false,
  agentTodos: true,
  approvalMode: 'ask',
  maxTurnsPerHour: 30,
  leadPausedReason: null,
  leadWait: [],
  roleChats: [],
  config: { found: true, gates: ['test'], hash: 'h', error: null },
  copyFiles: [],
  progress: { merged: 3, total: 7 },
  goalId: null,
  doneGoalId: null,
  ...o,
});

/** One that was linked, and nothing more. */
export const machine = (o: Partial<MachineView> = {}): MachineView => ({
  id: 'm1',
  name: 'MacBook',
  system: 'macos',
  version: '0.4.0',
  state: 'connected',
  pairedAt: T0,
  lastSeenAt: T0,
  lending: DEFAULT_LENDING,
  offer: null,
  accounts: [],
  roles: [],
  running: { there: 0, here: 0 },
  ...o,
});

export const load = (o: Partial<MachineLoad> = {}): MachineLoad => ({
  processor: 'Apple M2',
  cores: 8,
  cpuPct: 12.4,
  ramTotal: 16 * 1024 ** 3,
  ramFree: 4 * 1024 ** 3,
  diskTotal: 500 * 1024 ** 3,
  diskFree: 100 * 1024 ** 3,
  workers: { inUse: 1, total: 3 },
  ...o,
});

/** Of a helper with two slots, one of them taken. */
export const offer = (o: Partial<Offer> = {}): Offer => ({ mode: 'checks', reports: false, roles: [], slots: 2, full: false, foreign: false, free: 1, lendsToOthers: false, ...o });

/** This computer has asked another one to take the project. */
export const handover = (o: Partial<HandoverView> = {}): HandoverView => ({
  id: 'h1',
  projectId: 'p1',
  projectName: 'demo',
  direction: 'out',
  machineId: 'm1',
  state: 'proposed',
  problem: null,
  progress: null,
  waitsFor: [],
  needsConfirmation: false,
  expiresAt: T0 + 600_000,
  createdAt: T0,
  updatedAt: T0,
  ...o,
});

/** What this computer does for another one. */
export const lentWork = (o: Partial<LentWork> = {}): LentWork => ({
  machineId: 'm1',
  jobId: 'j1',
  kind: 'change',
  givenBy: 'MacBook',
  project: 'Shop',
  title: 'Build the login form',
  role: 'Full-Stack Developer',
  account: { alias: 'Claude Work', provider: 'claude' },
  checks: [],
  state: 'working',
  waitsFor: null,
  startedAt: T0,
  endedAt: null,
  end: null,
  ...o,
});

export const lentPage = (o: Partial<LentWorkPage> = {}): LentWorkPage => ({
  work: lentWork(),
  turn: { kind: 'turn', seq: 1, at: T0, turnId: 'turn1', state: 'running', errorKind: null, reason: null, endedAt: null },
  steps: [],
  firstSeq: 2,
  isCut: false,
  todo: null,
  revision: 1,
  ...o,
});

/** What the daemon answers about linked computers. */
export const linked = (machines: MachineView[], handovers: HandoverView[] = []) => ({
  'GET /api/link': { link: { state: 'on', note: null }, machines, local: null } satisfies LinkState,
  'GET /api/handovers': { handovers },
});

export const account = (o: Partial<AccountView> = {}): AccountView => ({
  id: 'a1',
  alias: 'Codex Work',
  provider: 'codex',
  auth: 'subscription',
  identity: null,
  plan: 'Pro',
  status: 'ready',
  sandbox: 'ready',
  sandboxNote: null,
  checkedAt: T0,
  maxParallel: 2,
  monthlyBudgetUsd: null,
  enabled: true,
  limitedUntil: null,
  running: 0,
  blocked: [],
  readings: [{ label: 'weekly', model: null, minutes: 10_080, usedPct: 39, resetsAt: T0 + 86_400_000, observedAt: T0, source: 'test' }],
  models: [],
  ...o,
});

/** Levels as a provider lists them. Their names are the ids in capitals. */
export const levels = (...ids: string[]): EffortLevel[] => ids.map(id => ({ id, name: id.toUpperCase() }));

export const model = (id: string, name: string, o: Partial<ModelInfo> = {}): ModelInfo => ({ id, name, description: '', isDefault: false, ...o });

export const session = (o: Partial<SessionView> = {}): SessionView => ({
  id: 's1',
  projectId: 'p1',
  taskId: null,
  role: 'lead',
  accountId: 'a1',
  title: 'Lead',
  runningTurn: null,
  setup: null,
  context: null,
  skills: [],
  createdAt: T0,
  endedAt: null,
  archivedAt: null,
  ...o,
});

export const task = (o: Partial<TaskView> = {}): TaskView => ({
  id: 't1',
  projectId: 'p1',
  role: 'frontend',
  kind: 'change',
  title: 'Build the login form',
  goalId: null,
  state: 'ready',
  stateSince: T0,
  priority: 0,
  reportsToOwner: false,
  leadReviews: true,
  mayPush: false,
  model: null,
  effort: null,
  dependsOn: [],
  correctivePasses: 0,
  branch: null,
  worktree: null,
  headSha: null,
  mergeSha: null,
  stackSha: null,
  stackBaseSha: null,
  stackTopSha: null,
  flags: [],
  wait: [],
  waitUntil: null,
  sessionId: null,
  accountId: null,
  progressNote: null,
  lastError: null,
  usage: null,
  createdAt: T0,
  updatedAt: T0,
  ...o,
});

export const gateRun = (o: Partial<GateRunView> = {}): GateRunView => ({
  id: 'g1',
  taskId: 't1',
  phase: 'verify',
  gate: 'test',
  sha: 'abc1234',
  configHash: 'h',
  status: 'running',
  exitCode: null,
  startedAt: T0,
  endedAt: null,
  ...o,
});

export const message = (o: Partial<MessageView> = {}): MessageView => ({
  id: 'm1',
  passed: null,
  projectId: 'p1',
  taskId: null,
  sessionId: 's1',
  sender: 'owner',
  recipient: 'lead',
  body: 'Hello',
  badge: null,
  source: null,
  deliveredTurn: null,
  createdAt: T0,
  ...o,
});

export const note = (o: Partial<Note> = {}): Note => ({
  id: 'n1',
  projectId: 'p1',
  text: 'Use pnpm',
  author: { by: 'owner' },
  pinned: false,
  approved: true,
  files: [],
  isOutdated: false,
  usedAt: 0,
  retiredAt: null,
  createdAt: T0,
  updatedAt: T0,
  ...o,
});

export const hold = (o: Partial<HoldView> = {}): HoldView => ({
  id: 'h1',
  projectId: 'p1',
  taskId: null,
  questionId: null,
  kind: 'owner_paused',
  createdBy: 'owner',
  reason: 'Stopped by you',
  expiresAt: null,
  createdAt: T0,
  ...o,
});

export const question = (o: Partial<QuestionView> = {}): QuestionView => ({
  id: 'q1',
  projectId: 'p1',
  audience: 'owner',
  askedRole: null,
  askedBy: 'lead',
  context: null,
  body: 'Which database?',
  options: [{ label: 'SQLite' }, { label: 'Postgres' }],
  multiple: false,
  taskIds: ['t1'],
  answer: null,
  createdAt: T0,
  answeredAt: null,
  ...o,
});

export const approval = (o: Partial<ApprovalView> = {}): ApprovalView => ({
  id: 'ap1',
  projectId: 'p1',
  turnId: 'turn1',
  taskId: null,
  title: 'Run a command',
  detail: { kind: 'command', command: 'pnpm install', cwd: 'C:/code/demo' },
  status: 'pending',
  createdAt: T0,
  decidedAt: null,
  ...o,
});

export const system = (o: Partial<SystemView> = {}): SystemView => ({
  computerName: 'LYCCE',
  system: 'windows',
  version: '0.1.0',
  cpuPct: 5,
  ramTotal: 64 * 1024 ** 3,
  ramFree: 34 * 1024 ** 3,
  ramOurs: 0,
  diskFree: 120 * 1024 ** 3,
  slots: { lead: { total: 1, inUse: 1 }, worker: { total: 3, inUse: 2 } },
  resourceBlock: null,
  ...o,
});

export const setup = (o: Partial<SetupView> = {}): SetupView => ({
  programs: [],
  ready: true,
  hasAccount: true,
  hasProject: true,
  system: 'windows',
  demo: false,
  ...o,
});

export const overview = (o: Partial<Overview> = {}): Overview => ({
  seq: 10,
  epoch: 'e1',
  projects: [project()],
  accounts: [account()],
  sessions: [session()],
  tasks: [],
  holds: [],
  approvals: [],
  questions: [],
  gateRuns: [],
  ...o,
});

export const scanned = (o: Partial<RouteResponse<'scanFolder'>> = {}): RouteResponse<'scanFolder'> => ({
  scan: { size: 'small', files: 12, codeFiles: 9, languages: [], frameworks: [], traits: [], features: [], featureCount: 0, intro: null },
  branch: 'main',
  earlierRoles: [],
  account: null,
  noAccount: 'No account is signed in',
  asking: null,
  ...o,
});

export const role = (o: Partial<Role> = {}): Role => ({
  projectId: 'p1',
  name: 'lead',
  title: 'Manager',
  access: 'read',
  instructions: '',
  bindings: [],
  reportsTo: 'lead',
  contacts: [],
  active: true,
  ...o,
});

export const snapshot = (o: Partial<ProjectSnapshot> = {}): ProjectSnapshot => ({
  seq: 10,
  epoch: 'e1',
  project: project(),
  roles: [],
  direct: null,
  rules: '',
  brain: { state: 'never', sha: null, indexedAt: null, error: null, problems: [] },
  tasks: [],
  sessions: [session()],
  leadSessionId: 's1',
  holds: [],
  approvals: [],
  questions: [],
  gateRuns: [],
  queuedMessages: [],
  ...o,
});

export const event = <K extends EventType>(
  seq: number,
  type: K,
  payload: EventMap[K],
  o: { projectId?: string | null; sessionId?: string | null; at?: number } = {},
): StoredEvent =>
  ({ seq, type, payload, projectId: 'p1', sessionId: type.startsWith('turn.') ? 's1' : null, at: T0 + seq * 1000, ...o }) as unknown as StoredEvent;

export const textItem = (seq: number, o: Partial<Extract<TimelineItem, { kind: 'text' }>> = {}): TimelineItem => ({
  kind: 'text',
  seq,
  at: T0 + seq * 1000,
  turnId: 'turn1',
  block: `b${seq}`,
  text: `text ${seq}`,
  final: true,
  ...o,
});

/** Two commits that wait: one of the task t1 and one that MINION didn't make. */
export const push = (o: Partial<PushView> = {}): PushView => ({
  remote: { name: 'GitHub', address: 'github.com/owner/demo', branch: 'main' },
  problem: null,
  headSha: 'd'.repeat(40),
  list: {
    fromSha: 'c'.repeat(40),
    count: 2,
    others: 1,
    commits: [
      { sha: 'd'.repeat(40), title: 'Fix <b>it</b> myself', taskId: null },
      { sha: 'e'.repeat(40), title: 'Build the login form', taskId: 't1' },
    ],
  },
  taskIds: ['t1'],
  state: 'idle',
  failure: null,
  ...o,
});
/** All of it is there already. */
export const pushed = (o: Partial<PushView> = {}): PushView => push({ list: { fromSha: 'd'.repeat(40), count: 0, others: 0, commits: [] }, taskIds: [], ...o });
