import {
  isEditable,
  type AccountRecord,
  type AccountView,
  type ApprovalRecord,
  type CommandRule,
  type DeviceRecord,
  type GateRunRecord,
  type GateRunView,
  type HoldRecord,
  type HoldView,
  type Id,
  type MessageRecord,
  type MessageView,
  type PictureRecord,
  type PictureView,
  type Note,
  type ProjectRecord,
  type ProjectView,
  type PushRecord,
  type QuestionRecord,
  type QuestionView,
  type RoleChatView,
  type SeenPictureRecord,
  type SessionRecord,
  type SessionView,
  type TaskRecord,
  type TaskView,
  type TokenUse,
  type TurnRecord,
  type TurnSetup,
} from '@orc/contracts';
import { defineTable } from './sql.ts';

export const projectsTable = defineTable<ProjectRecord>(
  'projects',
  [
    'id', 'name', 'rootPath', 'baseBranch', 'mode', 'mergePolicy', 'pushPolicy', 'leadReviews', 'approvalMode', 'maxTurnsPerHour', 'leadPausedReason',
    'leadWait', 'leadNotBefore', 'config', 'rules', 'copyFiles', 'createdAt', 'archivedAt',
  ],
  { json: ['leadWait', 'config', 'copyFiles'], bool: ['leadReviews'] },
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

/** `dependsOn` lives in its own table, see `TASK_SELECT`. */
export const tasksTable = defineTable<Omit<TaskRecord, 'dependsOn'>>(
  'tasks',
  [
    'id', 'projectId', 'role', 'kind', 'title', 'brief', 'acceptance', 'state', 'priority', 'model', 'effort', 'planAfter', 'leadReviews', 'mayPush', 'correctivePasses',
    'errorCount', 'nudges', 'interruptions', 'mergeRecorded', 'notBefore', 'branch', 'worktree', 'baseSha', 'headSha', 'submission', 'mergeSha',
    'mergeBaseSha', 'stackSha', 'stackBaseSha', 'stackTopSha', 'setbacks', 'flags', 'handoff', 'wait', 'waitUntil', 'progressNote', 'lastError', 'createdAt', 'updatedAt',
  ],
  { json: ['submission', 'setbacks', 'flags', 'handoff', 'wait'], bool: ['mergeRecorded', 'planAfter', 'leadReviews', 'mayPush'] },
);

export const sessionsTable = defineTable<SessionRecord>(
  'sessions',
  [
    'id', 'projectId', 'taskId', 'role', 'accountId', 'providerRef', 'tokenHash', 'title', 'handoff', 'costTotalUsd', 'context', 'skills',
    'createdAt', 'endedAt', 'archivedAt',
  ],
  { json: ['handoff', 'context', 'skills'] },
);

export const turnsTable = defineTable<TurnRecord>(
  'turns',
  [
    'id', 'sessionId', 'prompt', 'setup', 'state', 'errorKind', 'reason', 'costUsd', 'inputTokens', 'cachedTokens', 'cacheWriteTokens', 'outputTokens',
    'startedAt', 'endedAt',
  ],
  { json: ['setup'] },
);

type MessageRow = Omit<MessageRecord, 'source'> & { sourceTurn: Id | null; sourceBlock: string | null };
export const messagesTable = defineTable<MessageRow>(
  'messages',
  [
    'id', 'idempotencyKey', 'projectId', 'taskId', 'sessionId', 'sender', 'recipient', 'body', 'badge', 'sourceTurn',
    'sourceBlock', 'wakes', 'attempts', 'deliveredTurn', 'createdAt',
  ],
  { bool: ['wakes'] },
);

export const picturesTable = defineTable<PictureRecord>('pictures', [
  'id', 'projectId', 'messageId', 'taskId', 'type', 'bytes', 'givenSession', 'failures',
]);

export const seenPicturesTable = defineTable<SeenPictureRecord>('seen_pictures', ['id', 'projectId', 'sessionId', 'type', 'bytes', 'createdAt']);

/** The pictures of a row as JSON, for a subquery. NULL when it has none. */
const picturesOf = (condition: string): string =>
  `(SELECT iif(count(*) = 0, NULL, json_group_array(json_object('id', p.id, 'type', p.type, 'bytes', p.bytes) ORDER BY p.rowid))
    FROM pictures p WHERE ${condition})`;
export const MESSAGE_SELECT = `SELECT ${messagesTable.select('m')}, ${picturesOf('p.message_id = m.id')} AS pictures FROM messages m`;
export const decodePictures = (json: unknown): PictureView[] | null => (typeof json === 'string' ? (JSON.parse(json) as PictureView[]) : null);

export const questionsTable = defineTable<QuestionRecord>(
  'questions',
  ['id', 'projectId', 'sessionId', 'turnId', 'audience', 'askedRole', 'askedBy', 'context', 'body', 'options', 'multiple', 'answer', 'createdAt', 'answeredAt'],
  { json: ['options'], bool: ['multiple'] },
);

export const holdsTable = defineTable<HoldRecord>('holds', [
  'id', 'projectId', 'taskId', 'questionId', 'kind', 'createdBy', 'reason', 'expiresAt', 'createdAt', 'releasedAt',
]);

export const approvalsTable = defineTable<ApprovalRecord>(
  'approvals',
  ['id', 'projectId', 'turnId', 'taskId', 'title', 'detail', 'status', 'createdAt', 'decidedAt'],
  { json: ['detail'] },
);

export const pushesTable = defineTable<PushRecord>(
  'pushes',
  ['projectId', 'due', 'id', 'choice', 'by', 'state', 'attempts', 'notBefore', 'failure'],
  { json: ['choice', 'failure'] },
);

export const commandRulesTable = defineTable<CommandRule>('command_rules', ['id', 'projectId', 'shell', 'folder', 'command', 'createdAt']);

export const gateRunsTable = defineTable<GateRunRecord>(
  'gate_runs',
  ['id', 'taskId', 'phase', 'gate', 'sha', 'configHash', 'status', 'exitCode', 'startedAt', 'endedAt', 'logPath'],
  { rename: { sha: 'commit_sha' } },
);

export const devicesTable = defineTable<DeviceRecord>('devices', [
  'id', 'name', 'kind', 'tokenHash', 'createdAt', 'lastSeenAt', 'revokedAt',
]);

export const notesTable = defineTable<Note>('notes', ['id', 'projectId', 'text', 'author', 'pinned', 'approved', 'createdAt', 'updatedAt'], {
  json: ['author'],
  bool: ['pinned', 'approved'],
});

// Tasks and sessions come with what their views need, so that lists take one query -----------

export type TaskRow = TaskRecord & { reportsToOwner: boolean; isLeadsReview: boolean; openSessionId: Id | null; openAccountId: Id | null; usage: TokenUse | null };
export const TASK_SELECT = `
  SELECT ${tasksTable.select('t')},
    (SELECT json_group_array(d.depends_on ORDER BY d.rowid) FROM task_deps d WHERE d.task_id = t.id) AS dependsOn,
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
  task.reportsToOwner = Boolean(task.reportsToOwner);
  task.isLeadsReview = Boolean(task.isLeadsReview);
  task.usage = JSON.parse((task.usage as unknown as string | null) ?? 'null');
  return task;
};
export const taskRecordOf = ({ reportsToOwner: _r, isLeadsReview: _l, openSessionId: _s, openAccountId: _a, usage: _u, ...task }: TaskRow): TaskRecord => task;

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

export type ProjectRow = ProjectRecord & { merged: number; total: number; roleChats: RoleChatView[]; doneGoalId: Id | null };
export const PROJECT_SELECT = `
  SELECT ${projectsTable.select('p')}, p.done_goal_id AS doneGoalId,
    (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.state IN ('merged','accepted')) AS merged,
    (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.state NOT IN ('closed','cancelled')) AS total,
    (SELECT json_group_array(json_object('role', c.role, 'title', (SELECT r.title FROM roles r WHERE r.project_id = c.project_id AND r.name = c.role), 'pausedReason', c.paused_reason, 'wait', json(c.wait)) ORDER BY c.rowid)
     FROM role_chats c WHERE c.project_id = p.id AND (c.paused_reason IS NOT NULL OR c.wait <> '[]')) AS roleChats
  FROM projects p`;
export const decodeProject = (row: unknown): ProjectRow => {
  const project = projectsTable.decode(row) as ProjectRow;
  project.roleChats = JSON.parse(project.roleChats as unknown as string);
  return project;
};
export const projectRecordOf = ({ merged: _m, total: _t, roleChats: _c, doneGoalId: _d, ...project }: ProjectRow): ProjectRecord => project;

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
  approvalMode: p.approvalMode,
  maxTurnsPerHour: p.maxTurnsPerHour,
  leadPausedReason: p.leadPausedReason,
  leadWait: p.leadWait,
  roleChats: p.roleChats,
  config: p.config,
  copyFiles: p.copyFiles,
  progress: { merged: p.merged, total: p.total },
  doneGoalId: p.doneGoalId,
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
  state: t.state,
  priority: t.priority,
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
  createdAt: s.createdAt,
  endedAt: s.endedAt,
  archivedAt: s.archivedAt,
});

export const messageViewOf = (m: MessageRecord): MessageView => ({
  id: m.id,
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
