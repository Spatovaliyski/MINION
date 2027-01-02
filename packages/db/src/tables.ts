import {
  isEditable,
  type AccountRecord,
  type AccountView,
  type ApprovalRecord,
  type CommandRule,
  type DeviceRecord,
  type GateRunRecord,
  type GateRunView,
  type HandoverRecord,
  type HoldRecord,
  type HoldView,
  type Id,
  type LentSessionRecord,
  type MachineAccountRecord,
  type MachineRecord,
  type MessageRecord,
  type MessageView,
  type PictureRecord,
  type PictureView,
  type Note,
  type ProjectCopyRecord,
  type ProjectHelper,
  type ProjectRecord,
  type ProjectView,
  type PushRecord,
  type QuestionRecord,
  type QuestionView,
  type ReleaseRecord,
  type RemoteJobRecord,
  type RoleChatView,
  type SeenPictureRecord,
  type VideoRecord,
  type SessionRecord,
  type SessionView,
  type TaskRecord,
  type TaskView,
  type TokenUse,
  type TurnRecord,
  type TurnSetup,
} from '@orc/contracts';
import { defineTable, type Table } from './sql.ts';

export const projectsTable = defineTable<ProjectRecord>(
  'projects',
  [
    'id', 'name', 'rootPath', 'baseBranch', 'mode', 'mergePolicy', 'pushPolicy', 'leadReviews', 'freshReview', 'approvalMode', 'agentTodos', 'maxTurnsPerHour', 'leadPausedReason',
    'leadWait', 'leadNotBefore', 'config', 'rules', 'copyFiles', 'mainState', 'mainMachineId', 'mainEpoch', 'helperGates', 'runsOn', 'createdAt', 'archivedAt',
  ],
  { json: ['leadWait', 'config', 'copyFiles', 'helperGates'], bool: ['leadReviews', 'freshReview', 'agentTodos'] },
);

export const accountsTable = defineTable<AccountRecord>(
  'accounts',
  [
    'id', 'alias', 'provider', 'auth', 'homeDir', 'identity', 'plan', 'status', 'sandbox', 'sandboxNote', 'checkedAt',
    'loginExpiresAt', 'maxParallel', 'monthlyBudgetUsd', 'enabled', 'limitedUntil', 'limitStrikes', 'models', 'createdAt',
    'removedAt',
  ],
  { json: ['models'], bool: ['enabled'] },
);

/** `dependsOn` and `makers` live in their own tables, see `TASK_SELECT`. */
export const tasksTable = defineTable<Omit<TaskRecord, 'dependsOn' | 'makers'>>(
  'tasks',
  [
    'id', 'projectId', 'role', 'kind', 'title', 'brief', 'acceptance', 'state', 'stateSince', 'priority', 'backlog', 'clearedAt', 'model', 'effort', 'planAfter', 'leadReviews', 'mayPush', 'correctivePasses',
    'errorCount', 'nudges', 'interruptions', 'mergeRecorded', 'notBefore', 'branch', 'worktree', 'baseSha', 'headSha', 'submission', 'mergeSha',
    'mergeBaseSha', 'stackSha', 'stackBaseSha', 'stackTopSha', 'setbacks', 'flags', 'handoff', 'wait', 'waitUntil', 'progressNote', 'lastError', 'machineId', 'runsOn', 'runEpoch', 'fromHelper', 'mergeYes', 'takesBack', 'conflicts', 'facts', 'conflict', 'bringing', 'createdAt', 'updatedAt',
  ],
  { json: ['submission', 'setbacks', 'flags', 'handoff', 'wait', 'mergeYes', 'facts', 'conflict'], bool: ['mergeRecorded', 'planAfter', 'leadReviews', 'mayPush', 'fromHelper', 'backlog'] },
);

export const sessionsTable = defineTable<SessionRecord>(
  'sessions',
  [
    'id', 'projectId', 'taskId', 'role', 'accountId', 'providerRef', 'tokenHash', 'title', 'handoff', 'costTotalUsd', 'context', 'skills', 'todo',
    'createdAt', 'endedAt', 'archivedAt',
  ],
  { json: ['handoff', 'context', 'skills', 'todo'] },
);

export const turnsTable = defineTable<TurnRecord>(
  'turns',
  [
    'id', 'sessionId', 'prompt', 'setup', 'state', 'errorKind', 'reason', 'costUsd', 'inputTokens', 'cachedTokens', 'cacheWriteTokens', 'outputTokens',
    'machineId', 'startedAt', 'firstOutputAt', 'toolUse', 'endedAt',
  ],
  { json: ['setup', 'toolUse'] },
);

type MessageRow = Omit<MessageRecord, 'source'> & { sourceTurn: Id | null; sourceBlock: string | null };
export const messagesTable = defineTable<MessageRow>(
  'messages',
  [
    'id', 'idempotencyKey', 'projectId', 'taskId', 'sessionId', 'sender', 'recipient', 'body', 'badge', 'sourceTurn',
    'sourceBlock', 'wakes', 'attempts', 'deliveredTurn', 'passed', 'createdAt',
  ],
  { bool: ['wakes'] },
);

export const picturesTable = defineTable<PictureRecord>('pictures', [
  'id', 'projectId', 'messageId', 'taskId', 'type', 'bytes', 'givenSession', 'failures', 'videoId', 'moments',
], { json: ['moments'] });

export const videosTable = defineTable<VideoRecord>('videos', ['id', 'projectId', 'type', 'bytes', 'createdAt', 'facts'], { json: ['facts'] });

export const seenPicturesTable = defineTable<SeenPictureRecord>('seen_pictures', ['id', 'projectId', 'sessionId', 'type', 'bytes', 'createdAt']);

/** The pictures of a row as JSON, for a subquery. NULL when it has none. */
const picturesOf = (condition: string): string =>
  `(SELECT iif(count(*) = 0, NULL, json_group_array(json_object('id', p.id, 'type', p.type, 'bytes', p.bytes, 'video', iif(v.facts IS NULL, NULL, json_object('id', v.id, 'durationMs', v.facts ->> 'durationMs', 'moments', json(coalesce(p.moments, '[]'))))) ORDER BY p.rowid))
    FROM pictures p LEFT JOIN videos v ON v.id = p.video_id WHERE ${condition})`;
/** Those of a task, for its page. */
export const TASK_PICTURES = `SELECT ${picturesOf('p.task_id = @id')} AS pictures`;
export const MESSAGE_SELECT = `SELECT ${messagesTable.select('m')}, ${picturesOf('p.message_id = m.id')} AS pictures FROM messages m`;
export const decodePictures = (json: unknown): PictureView[] | null => 
  typeof json === 'string' ? (JSON.parse(json) as (PictureView & { video: PictureView['video'] | null })[]).map(({ video, ...picture }) => ({ ...picture, ...(video && { video }) })) : null;

export const questionsTable = defineTable<QuestionRecord>(
  'questions',
  ['id', 'projectId', 'sessionId', 'turnId', 'audience', 'askedRole', 'askedBy', 'context', 'body', 'options', 'multiple', 'answer', 'createdAt', 'answeredAt'],
  { json: ['options'], bool: ['multiple'] },
);

export const holdsTable = defineTable<HoldRecord>('holds', [
  'id', 'projectId', 'taskId', 'questionId', 'kind', 'createdBy', 'reason', 'expiresAt', 'createdAt', 'releasedAt',
]);

/** What belongs to this computer names none, as in the views. */
const namingHelpers = <R extends { machineId?: Id }>(table: Table<R>): Table<R> => ({
  ...table,
  decode: row => {
    const record = table.decode(row);
    if (record.machineId === null) delete record.machineId;
    return record;
  },
});

const approvalRows = namingHelpers(
  defineTable<ApprovalRecord>(
    'approvals',
    ['id', 'projectId', 'turnId', 'taskId', 'title', 'detail', 'status', 'createdAt', 'decidedAt', 'lead', 'ownerUntil', 'unanswered', 'machineId'],
    { json: ['detail', 'lead'], bool: ['unanswered'] },
  ),
);
export const approvalsTable: Table<ApprovalRecord> = {
  ...approvalRows,
  decode: row => {
    const record = approvalRows.decode(row);
    for (const name of ['lead', 'ownerUntil', 'unanswered'] as const) if (!record[name]) delete record[name];
    return record;
  },
};

export const pushesTable = defineTable<PushRecord>(
  'pushes',
  ['projectId', 'due', 'id', 'choice', 'by', 'state', 'attempts', 'notBefore', 'failure'],
  { json: ['choice', 'failure'] },
);

export const commandRulesTable = defineTable<CommandRule>('command_rules', ['id', 'projectId', 'shell', 'folder', 'command', 'createdAt']);

export const gateRunsTable = namingHelpers(
  defineTable<GateRunRecord>(
    'gate_runs',
    ['id', 'taskId', 'phase', 'gate', 'sha', 'configHash', 'status', 'exitCode', 'startedAt', 'endedAt', 'logPath', 'machineId'],
    { rename: { sha: 'commit_sha' } },
  ),
);

export const devicesTable = defineTable<DeviceRecord>('devices', [
  'id', 'name', 'kind', 'tokenHash', 'createdAt', 'lastSeenAt', 'revokedAt',
]);

export const notesTable = defineTable<Note>('notes', ['id', 'projectId', 'text', 'author', 'pinned', 'approved', 'createdAt', 'updatedAt', 'files', 'isOutdated', 'usedAt', 'retiredAt'], {
  json: ['author', 'files'],
  bool: ['pinned', 'approved', 'isOutdated'],
});

// Other computers ---------------------------------------------------------------------------

/** `lending` has a column for each part, so that the schema can name its rules. */
type MachineRow = Omit<MachineRecord, 'lending'> & {
  lendMode: MachineRecord['lending']['mode'];
  lendReports: boolean;
  lendRoles: string[];
  lendFull: boolean;
  lendForeign: boolean;
  lendAccounts: Id[];
};
export const machinesTable = defineTable<MachineRow>(
  'machines',
  [
    'id', 'name', 'pin', 'publicKey', 'addresses', 'system', 'version', 'lendMode', 'lendReports', 'lendRoles', 'lendFull', 'lendForeign',
    'lendAccounts', 'offer', 'pairedAt', 'lastSeenAt', 'revokedAt', 'revokedWhy',
  ],
  { json: ['addresses', 'lendRoles', 'lendAccounts', 'offer'], bool: ['lendReports', 'lendFull', 'lendForeign'] },
);
export const machineRowOf = <M extends Partial<MachineRecord>>({ lending, ...machine }: M): Omit<M, 'lending'> & Partial<MachineRow> => ({
  ...machine,
  ...(lending && {
    lendMode: lending.mode,
    lendReports: lending.reports,
    lendRoles: lending.roles,
    lendFull: lending.full,
    lendForeign: lending.foreign,
    lendAccounts: lending.accounts,
  }),
});
export const decodeMachine = (row: unknown): MachineRecord => {
  const { lendMode: mode, lendReports: reports, lendRoles: roles, lendFull: full, lendForeign: foreign, lendAccounts: accounts, ...machine } =
    machinesTable.decode(row);
  return { ...machine, lending: { mode, reports, roles, full, foreign, accounts } };
};

export const machineAccountsTable = defineTable<MachineAccountRecord>(
  'machine_accounts',
  ['machineId', 'accountKey', 'provider', 'auth', 'signedIn', 'canWrite', 'sandbox', 'limitedUntil', 'models', 'readings'],
  { json: ['models', 'readings'], bool: ['signedIn', 'canWrite'] },
);
export const projectCopiesTable = defineTable<ProjectCopyRecord>('project_copies', ['machineId', 'projectId', 'name', 'mainEpoch', 'roles', 'lastUsedAt'], {
  json: ['roles'],
});
export const lentSessionsTable = defineTable<LentSessionRecord>('lent_sessions', [
  'machineId', 'sessionId', 'projectId', 'taskId', 'accountId', 'providerRef', 'createdAt',
]);
export const remoteJobsTable = defineTable<RemoteJobRecord>('remote_jobs', [
  'machineId', 'id', 'direction', 'projectId', 'taskId', 'turnId', 'kind', 'epoch', 'role', 'isFull', 'isForeign', 'accountId', 'asked', 'state', 'lastSeq', 'sentSeq',
  'leaseUntil', 'createdAt', 'endedAt',
], { json: ['asked'], bool: ['isFull', 'isForeign'] });
export const handoversTable = defineTable<HandoverRecord>(
  'handovers',
  [
    'id', 'projectId', 'projectName', 'direction', 'machineId', 'state', 'problem', 'epoch', 'rootPath', 'digest', 'review', 'confirmedAt', 'expiresAt',
    'createdAt', 'updatedAt',
  ],
  { json: ['review'] },
);
export const releasesTable = defineTable<ReleaseRecord>('handover_releases', [
  'projectId', 'epoch', 'handoverId', 'digest', 'signature', 'oldKey', 'newPin', 'createdAt',
]);

// Tasks and sessions come with what their views need, so that lists take one query -----------

export type TaskRow = TaskRecord & { reportsToOwner: boolean; isLeadsReview: boolean; goalId: Id | null; openSessionId: Id | null; openAccountId: Id | null; usage: TokenUse | null };
export const TASK_SELECT = `
  SELECT ${tasksTable.select('t')}, t.goal_id AS goalId,
    (SELECT json_group_array(d.depends_on ORDER BY d.rowid) FROM task_deps d WHERE d.task_id = t.id) AS dependsOn,
    (SELECT json_group_array(k.machine_id ORDER BY k.rowid) FROM task_makers k WHERE k.task_id = t.id) AS makers,
    coalesce((SELECT r.reports_to = 'owner' FROM roles r WHERE r.project_id = t.project_id AND r.name = t.role), 0) AS reportsToOwner,
    coalesce(t.lead_reviews, (SELECT p.lead_reviews FROM projects p WHERE p.id = t.project_id)) AS isLeadsReview,
    (SELECT iif(count(*) = 0, NULL, json_object('inputTokens', sum(u.input_tokens), 'cachedTokens', sum(u.cached_tokens),
        'cacheWriteTokens', sum(u.cache_write_tokens), 'outputTokens', sum(u.output_tokens)))
      FROM sessions us JOIN turns u ON u.session_id = us.id WHERE us.task_id = t.id AND u.input_tokens IS NOT NULL) AS usage,
    os.id AS openSessionId, os.account_id AS openAccountId
  FROM tasks t LEFT JOIN sessions os ON os.task_id = t.id AND os.ended_at IS NULL`;
export const decodeTask = (row: unknown): TaskRow => {
  const task = tasksTable.decode(row) as TaskRow;
  task.dependsOn = JSON.parse(task.dependsOn as unknown as string);
  task.makers = JSON.parse(task.makers as unknown as string);
  task.reportsToOwner = Boolean(task.reportsToOwner);
  task.isLeadsReview = Boolean(task.isLeadsReview);
  task.usage = JSON.parse((task.usage as unknown as string | null) ?? 'null');
  return task;
};
export const taskRecordOf = ({ reportsToOwner: _r, isLeadsReview: _l, goalId: _g, openSessionId: _s, openAccountId: _a, usage: _u, ...task }: TaskRow): TaskRecord => task;

/** `setup`: undefined when its last turn is from before that was kept, as in `SessionView`. */
export type SessionRow = SessionRecord & { runningId: Id | null; runningSince: number | null; setup: TurnSetup | null | undefined };
const NOT_KEPT = 'not kept';
export const SESSION_SELECT = `
  SELECT ${sessionsTable.select('s')}, rt.id AS runningId, rt.started_at AS runningSince,
    (SELECT coalesce(l.setup, '${NOT_KEPT}') FROM turns l WHERE l.rowid = (SELECT max(n.rowid) FROM turns n WHERE n.session_id = s.id)) AS setup
  FROM sessions s LEFT JOIN turns rt ON rt.session_id = s.id AND rt.state = 'running'`;
export const decodeSession = (row: unknown): SessionRow => {
  const session = sessionsTable.decode(row) as SessionRow;
  const setup = session.setup as unknown as string | null;
  session.setup = setup === NOT_KEPT ? undefined : (JSON.parse(setup ?? 'null') as TurnSetup | null);
  return session;
};
export const sessionRecordOf = ({ runningId: _r, runningSince: _t, setup: _u, ...session }: SessionRow): SessionRecord => session;

export type ProjectRow = ProjectRecord & { merged: number; total: number; roleChats: RoleChatView[]; helpers: ProjectHelper[]; goalId: Id | null; doneGoalId: Id | null };
export const PROJECT_SELECT = `
  SELECT ${projectsTable.select('p')}, p.goal_id AS goalId, p.done_goal_id AS doneGoalId,
    (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.state IN ('merged','accepted') AND t.cleared_at IS NULL) AS merged,
    (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.state NOT IN ('closed','cancelled') AND t.backlog = 0 AND t.cleared_at IS NULL) AS total,
    (SELECT json_group_array(json_object('role', c.role, 'title', (SELECT r.title FROM roles r WHERE r.project_id = c.project_id AND r.name = c.role), 'pausedReason', c.paused_reason, 'wait', json(c.wait)) ORDER BY c.rowid)
     FROM role_chats c WHERE c.project_id = p.id AND (c.paused_reason IS NOT NULL OR c.wait <> '[]')) AS roleChats,
    (SELECT json_group_array(json_object('machineId', h.machine_id, 'sendIgnoredFiles', json(iif(h.send_ignored, 'true', 'false'))) ORDER BY h.rowid)
     FROM project_machines h WHERE h.project_id = p.id) AS helpers
  FROM projects p`;
export const decodeProject = (row: unknown): ProjectRow => {
  const project = projectsTable.decode(row) as ProjectRow;
  project.roleChats = JSON.parse(project.roleChats as unknown as string);
  project.helpers = JSON.parse(project.helpers as unknown as string);
  return project;
};
export const projectRecordOf = ({ merged: _m, total: _t, roleChats: _c, helpers: _h, goalId: _g, doneGoalId: _d, ...project }: ProjectRow): ProjectRecord => project;

export const decodeMessage = (row: unknown): MessageRecord => {
  const { sourceTurn, sourceBlock, ...message } = messagesTable.decode(row);
  const { pictures: json, ...rest } = message as typeof message & { pictures?: unknown };
  const pictures = decodePictures(json);
  return { ...rest, source: sourceTurn === null ? null : { turnId: sourceTurn, block: sourceBlock ?? '' }, ...(pictures && { pictures }) };
};

// Views. Where a record holds something private (the folder of a login, a token hash), every field is named,
// so that a new column never reaches a view by accident.

export const projectViewOf = (p: ProjectRow): ProjectView => ({
  id: p.id,
  name: p.name,
  rootPath: p.rootPath,
  baseBranch: p.baseBranch,
  mode: p.mode,
  mergePolicy: p.mergePolicy,
  pushPolicy: p.pushPolicy,
  leadReviews: p.leadReviews,
  freshReview: p.freshReview,
  approvalMode: p.approvalMode,
  agentTodos: p.agentTodos,
  maxTurnsPerHour: p.maxTurnsPerHour,
  leadPausedReason: p.leadPausedReason,
  leadWait: p.leadWait,
  roleChats: p.roleChats,
  config: p.config,
  copyFiles: p.copyFiles,
  progress: { merged: p.merged, total: p.total },
  goalId: p.goalId,
  doneGoalId: p.doneGoalId,
  ...((p.mainState !== 'here' || p.mainEpoch > 1) && { main: { state: p.mainState, machineId: p.mainMachineId, epoch: p.mainEpoch } }),
  ...(p.helpers.length > 0 && { helpers: p.helpers }),
  ...(p.helperGates && { helperGates: p.helperGates }),
  ...(p.runsOn !== 'auto' && { runsOn: p.runsOn }),
});

export const accountViewOf = (
  a: AccountRecord,
  { running, blocked, readings }: Pick<AccountView, 'running' | 'blocked' | 'readings'>,
): AccountView => ({
  id: a.id,
  alias: a.alias,
  provider: a.provider,
  auth: a.auth,
  identity: a.identity,
  plan: a.plan,
  status: a.status,
  sandbox: a.sandbox,
  sandboxNote: a.sandboxNote,
  checkedAt: a.checkedAt,
  maxParallel: a.maxParallel,
  monthlyBudgetUsd: a.monthlyBudgetUsd,
  enabled: a.enabled,
  limitedUntil: a.limitedUntil,
  running,
  blocked,
  readings,
  models: a.models,
});

export const taskViewOf = (t: TaskRow): TaskView => ({
  id: t.id,
  projectId: t.projectId,
  role: t.role,
  kind: t.kind,
  title: t.title,
  goalId: t.goalId,
  state: t.state,
  stateSince: t.stateSince,
  priority: t.priority,
  ...(t.backlog && { backlog: true as const }),
  ...(t.clearedAt !== null && { clearedAt: t.clearedAt }),
  reportsToOwner: t.reportsToOwner,
  leadReviews: t.isLeadsReview,
  mayPush: t.mayPush,
  model: t.model,
  effort: t.effort,
  dependsOn: t.dependsOn,
  correctivePasses: t.correctivePasses,
  branch: t.branch,
  worktree: t.worktree,
  headSha: t.headSha,
  mergeSha: t.mergeSha,
  stackSha: t.stackSha,
  stackBaseSha: t.stackBaseSha,
  stackTopSha: t.stackTopSha,
  flags: t.flags,
  wait: t.wait,
  waitUntil: t.waitUntil,
  sessionId: t.openSessionId,
  accountId: t.openAccountId,
  progressNote: t.progressNote,
  lastError: t.lastError,
  usage: t.usage,
  ...(t.machineId !== null && { machineId: t.machineId }),
  ...(t.runsOn !== null && { runsOn: t.runsOn }),
  ...(t.makers.length > 0 && { makers: t.makers }),
  ...(t.mergeYes !== null && { mergeYes: t.mergeYes }),
  ...(t.takesBack !== null && { takesBack: t.takesBack }),
  ...(t.facts !== null && { facts: t.facts }),
  ...(t.conflict !== null && { conflict: t.conflict }),
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
});

export const sessionViewOf = (s: SessionRow): SessionView => ({
  id: s.id,
  projectId: s.projectId,
  taskId: s.taskId,
  role: s.role,
  accountId: s.accountId,
  title: s.title,
  runningTurn: s.runningId === null || s.runningSince === null ? null : { id: s.runningId, startedAt: s.runningSince },
  ...(s.setup !== undefined && { setup: s.setup }),
  context: s.context,
  skills: s.skills,
  ...(s.todo !== null && { todo: s.todo }),
  createdAt: s.createdAt,
  endedAt: s.endedAt,
  archivedAt: s.archivedAt,
});

export const messageViewOf = (m: MessageRecord): MessageView => ({
  id: m.id,
  passed: m.passed,
  projectId: m.projectId,
  taskId: m.taskId,
  sessionId: m.sessionId,
  sender: m.sender,
  recipient: m.recipient,
  body: m.body,
  badge: m.badge,
  source: m.source,
  deliveredTurn: m.deliveredTurn,
  createdAt: m.createdAt,
  ...(m.pictures && { pictures: m.pictures }),
  ...(isEditable(m) && { isEditable: true }),
});

export const questionViewOf = (q: QuestionRecord, taskIds: Id[]): QuestionView => ({
  id: q.id,
  projectId: q.projectId,
  audience: q.audience,
  askedRole: q.askedRole,
  askedBy: q.askedBy,
  context: q.context,
  body: q.body,
  options: q.options,
  multiple: q.multiple,
  taskIds,
  answer: q.answer,
  createdAt: q.createdAt,
  answeredAt: q.answeredAt,
});

export const holdViewOf = ({ releasedAt: _, ...hold }: HoldRecord): HoldView => hold;
export const gateRunViewOf = ({ logPath: _, ...run }: GateRunRecord): GateRunView => run;
