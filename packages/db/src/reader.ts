import {
  agentRoleOf,
  DIRECT_ROLE,
  OWN_ROLES,
  LEAD_ROLE,
  MAX_AWAY_ITEMS,
  OrcError,
  type AccountRecord,
  type AccountState,
  type ApprovalRecord,
  type AwayItem,
  type BrainStatus,
  type DeviceRecord,
  type EventMap,
  type EventType,
  type GateRunRecord,
  type ForgetRecord,
  type HoldRecord,
  type Id,
  type MachineAccountRecord,
  type MachineRecord,
  type MergeYes,
  type MessageRecord,
  type Ms,
  type ProcessRecord,
  type ProjectRecord,
  type PushChoice,
  type QuestionRecord,
  type QuestionView,
  type QuotaReading,
  type Reader,
  type Role,
  type RoleBinding,
  type RoleChat,
  type SessionRecord,
  type StoredEvent,
  type TaskRecord,
  type TurnRecord,
  type WaitReason,
} from '@orc/contracts';
import { readMeta } from './meta.ts';
import { readDeparting } from './moving.ts';
import { groupBy, readInboxes, readRunningTurns, readSchedulerInput } from './scheduler-input.ts';
import { readSettings } from './settings.ts';
import { jsonList, where, type Sql } from './sql.ts';
import {
  accountsTable,
  accountViewOf,
  approvalsTable,
  pushesTable,
  commandRulesTable,
  decodeMessage,
  decodeProject,
  decodeSession,
  decodeTask,
  decodeMachine,
  devicesTable,
  gateRunsTable,
  gateRunViewOf,
  handoversTable,
  holdsTable,
  holdViewOf,
  lentSessionsTable,
  machineAccountsTable,
  machinesTable,
  MESSAGE_SELECT as MESSAGES,
  picturesTable,
  messageViewOf,
  notesTable,
  PROJECT_SELECT,
  projectCopiesTable,
  projectRecordOf,
  projectViewOf,
  questionsTable,
  questionViewOf,
  releasesTable,
  remoteJobsTable,
  seenPicturesTable,
  videosTable,
  TASK_PICTURES,
  decodePictures,
  SESSION_SELECT,
  sessionRecordOf,
  sessionViewOf,
  TASK_SELECT,
  taskRecordOf,
  taskViewOf,
  turnsTable,
  type ProjectRow,
  type SessionRow,
  type TaskRow,
} from './tables.ts';
import { readTimeline } from './timeline.ts';
import { readProjectUsage } from './usage.ts';

interface EventRow {
  seq: number;
  projectId: Id | null;
  sessionId: Id | null;
  type: EventType;
  payload: string;
  at: number;
}
/** Also used for live events, so that they look exactly like replayed ones. */
export const storedEventOf = (row: EventRow): StoredEvent =>
  ({ ...row, payload: JSON.parse(row.payload) as EventMap[EventType] }) as StoredEvent;

/** Lists over all projects leave out removed ones: their records are found by id only. */
const inUse = (projectColumn: string): string => `${projectColumn} IN (SELECT id FROM projects WHERE archived_at IS NULL)`;

const ACCOUNTS = `SELECT ${accountsTable.select('a')} FROM accounts a`;
const TURNS = `SELECT ${turnsTable.select('r')} FROM turns r`;
const QUESTIONS = `SELECT ${questionsTable.select('q')} FROM questions q`;
const HOLDS = `SELECT ${holdsTable.select('h')} FROM holds h`;
const APPROVALS = `SELECT ${approvalsTable.select('a')} FROM approvals a`;
/** Of one task, in its history. */
const MAX_REQUESTS = 100;
const GATE_RUNS = `SELECT ${gateRunsTable.select('g')} FROM gate_runs g`;
const COMMAND_RULES = `SELECT ${commandRulesTable.select('r')} FROM command_rules r`;
const NOTES = `SELECT ${notesTable.select('n')} FROM notes n`;
const DEVICES = `SELECT ${devicesTable.select('d')} FROM devices d`;
const PICTURES = `SELECT ${picturesTable.select('p')} FROM pictures p`;
const VIDEOS = `SELECT ${videosTable.select('v')} FROM videos v`;
const MACHINES = `SELECT ${machinesTable.select('m')} FROM machines m`;
const REMOTE_JOBS = `SELECT ${remoteJobsTable.select('j')} FROM remote_jobs j`;
const HANDOVERS = `SELECT ${handoversTable.select('h')} FROM handovers h`;

/** For a subquery on the project `p`. A task of a role that reports to the owner is none of the Manager's goal. */
export const OPEN_TASKS_OF_LEAD = `SELECT 1 FROM tasks t LEFT JOIN roles r ON r.project_id = t.project_id AND r.name = t.role
  WHERE t.project_id = p.id AND t.state NOT IN ('merged','accepted','closed','cancelled') AND t.backlog = 0 AND coalesce(r.reports_to, 'lead') = 'lead'`;

const NOT_INDEXED: BrainStatus = { state: 'never', sha: null, indexedAt: null, error: null, problems: [] };

/** Columns: project_id, path, symbols, headings. The weights are those packages/brain was tuned with (`BM25` there). */
const BRAIN_SCORE = 'bm25(brain_fts, 0.0, 4.0, 6.0, 2.0)';

/**
 * What came last, and the order in which an agent reads its messages, go by rowid. The clock can
 * be set back, and then the last turn or an owner's correction would seem older than the first.
 */
export const createReader = (sql: Sql, epoch: string): Reader => {
  const one = <R>(decode: (row: unknown) => R, text: string, params?: Record<string, unknown>): R | null => {
    const row = sql.get(text, params);
    return row === undefined ? null : decode(row);
  };
  const many = <R>(decode: (row: unknown) => R, text: string, params?: Record<string, unknown>): R[] => sql.all(text, params).map(decode);

  const projectRow = (id: Id): ProjectRow | null => one(decodeProject, `${PROJECT_SELECT} WHERE p.id = @id`, { id });
  const projectRows = (): ProjectRow[] => many(decodeProject, `${PROJECT_SELECT} WHERE p.archived_at IS NULL ORDER BY p.created_at, p.rowid`);

  const taskRow = (id: Id): TaskRow | null => one(decodeTask, `${TASK_SELECT} WHERE t.id = @id`, { id });
  const taskRows = ({ projectId, states }: Parameters<Reader['tasks']>[0]): TaskRow[] =>
    many(
      decodeTask,
      `${TASK_SELECT} ${where(
        projectId === undefined ? inUse('t.project_id') : 't.project_id = @projectId',
        states && 't.state IN (SELECT value FROM json_each(@states))',
      )} ORDER BY t.priority DESC, t.created_at, t.rowid`,
      { projectId, states: jsonList(states ?? []) },
    );

  const sessionRow = (condition: string, params: Record<string, unknown>): SessionRow | null =>
    one(decodeSession, `${SESSION_SELECT} WHERE ${condition}`, params);
  const sessionRecord = (condition: string, params: Record<string, unknown>): SessionRecord | null => {
    const row = sessionRow(condition, params);
    return row && sessionRecordOf(row);
  };
  const openRoleSession = (projectId: Id, role: string): SessionRecord | null =>
    sessionRecord('s.project_id = @projectId AND s.role = @role AND s.task_id IS NULL AND s.ended_at IS NULL', { projectId, role });
  const lastRoleSession = (projectId: Id, role: string): SessionRecord | null =>
    sessionRecord('s.project_id = @projectId AND s.role = @role AND s.task_id IS NULL ORDER BY s.ended_at IS NOT NULL, s.ended_at DESC, s.rowid DESC LIMIT 1', { projectId, role });
  const sessionRows = (condition: string, params: Record<string, unknown> = {}): SessionRow[] =>
    many(decodeSession, `${SESSION_SELECT} WHERE ${condition} ORDER BY s.created_at, s.rowid`, params);

  const readings = (): Map<Id, QuotaReading[]> => {
    const rows = sql.all<QuotaReading & { accountId: Id }>(
      `SELECT account_id AS accountId, label, minutes, used_pct AS usedPct, resets_at AS resetsAt, model, observed_at AS observedAt, source
       FROM quota_readings ORDER BY rowid`,
    );
    const groups = groupBy(rows, row => row.accountId);
    return new Map([...groups].map(([id, list]) => [id, list.map(({ accountId: _, ...reading }) => reading)]));
  };
  const blocks = (): Map<Id, AccountState['blocked']> => {
    const rows = sql.all<AccountState['blocked'][number] & { accountId: Id }>(
      'SELECT account_id AS accountId, model, reason FROM start_failures WHERE blocked = 1 ORDER BY rowid',
    );
    const groups = groupBy(rows, row => row.accountId);
    return new Map([...groups].map(([id, list]) => [id, list.map(({ model, reason }) => ({ model, reason }))]));
  };
  const accounts = (): AccountRecord[] => many(accountsTable.decode, `${ACCOUNTS} WHERE a.removed_at IS NULL ORDER BY a.created_at, a.rowid`);
  const account = (id: Id): AccountRecord | null => one(accountsTable.decode, `${ACCOUNTS} WHERE a.id = @id`, { id });
  const viewAccounts = (list: AccountRecord[]) => {
    const running = readRunningTurns(sql);
    const blocked = blocks();
    const known = readings();
    return list.map(a =>
      accountViewOf(a, { running: running.get(a.id) ?? 0, blocked: blocked.get(a.id) ?? [], readings: known.get(a.id) ?? [] }),
    );
  };

  /** Everybody with accounts and a conversation, the agent that works without the team included. */
  const allRoles = (projectId: Id): Role[] => {
    const bindings = groupBy(
      sql.all<Omit<RoleBinding, 'effort'> & { role: string; effort: string | null }>(
        'SELECT role, account_id AS accountId, rank, model, effort FROM role_bindings WHERE project_id = @projectId ORDER BY rank',
        { projectId },
      ),
      row => row.role,
    );
    return sql
      .all<Omit<Role, 'bindings' | 'contacts' | 'active'> & { contacts: string; active: 0 | 1 }>(
        'SELECT project_id AS projectId, name, title, access, instructions, reports_to AS reportsTo, contacts, active FROM roles WHERE project_id = @projectId ORDER BY rowid',
        { projectId },
      )
      .map(role => ({ ...role, active: role.active === 1, contacts: JSON.parse(role.contacts) as string[], bindings: (bindings.get(role.name) ?? []).map(({ accountId, rank, model, effort }) => ({ accountId, rank, model, ...(effort !== null && { effort }) })) }));
  };

  const roles = (projectId: Id): Role[] => allRoles(projectId).filter(({ name }) => !OWN_ROLES.includes(name));
  const role = (projectId: Id, name: string): Role | null => allRoles(projectId).find(each => each.name === name) ?? null;

  const questionViews = (list: QuestionRecord[]): QuestionView[] => {
    const held = groupBy(
      sql.all<{ questionId: Id; taskId: Id }>(
        `SELECT question_id AS questionId, task_id AS taskId FROM holds
         WHERE question_id IN (SELECT value FROM json_each(@ids)) AND task_id IS NOT NULL
         GROUP BY question_id, task_id ORDER BY min(rowid)`,
        { ids: jsonList(list.map(question => question.id)) },
      ),
      row => row.questionId,
    );
    return list.map(question => questionViewOf(question, (held.get(question.id) ?? []).map(row => row.taskId)));
  };

  const activeHolds = ({ projectId, taskId, questionId }: Parameters<Reader['activeHolds']>[0], now: number): HoldRecord[] =>
    many(
      holdsTable.decode,
      `${HOLDS} ${where(
        'h.released_at IS NULL AND (h.expires_at IS NULL OR h.expires_at > @now)',
        projectId !== undefined && 'h.project_id = @projectId',
        taskId !== undefined &&
          '(h.task_id = @taskId OR (h.task_id IS NULL AND h.project_id = (SELECT project_id FROM tasks WHERE id = @taskId)))',
        questionId !== undefined && 'h.question_id = @questionId',
        projectId === undefined && taskId === undefined && questionId === undefined && inUse('h.project_id'),
      )} ORDER BY h.created_at, h.rowid`,
      { projectId, taskId, questionId, now },
    );

  const titleOf = (taskId: Id): string => sql.value<string>('SELECT title FROM tasks WHERE id = @taskId', { taskId }) ?? '';

  const pendingApprovals = ({ projectId, turnId, taskId }: Parameters<Reader['pendingApprovals']>[0]): ApprovalRecord[] =>
    many(
      approvalsTable.decode,
      `${APPROVALS} ${where(
        "a.status = 'pending'",
        projectId !== undefined && 'a.project_id = @projectId',
        turnId !== undefined && 'a.turn_id = @turnId',
        taskId !== undefined && 'a.task_id = @taskId',
        projectId === undefined && turnId === undefined && taskId === undefined && inUse('a.project_id'),
      )} ORDER BY a.created_at, a.rowid`,
      { projectId, turnId, taskId },
    );

  // The last decision counts: a no takes back an earlier yes to the same commit.
  const mergeApproval = (taskId: Id, headSha: string): ApprovalRecord | null =>
    one(
      approvalsTable.decode,
      `${APPROVALS} WHERE a.status = 'allowed' AND a.id = (
         SELECT id FROM approvals WHERE task_id = @taskId AND head_sha = @headSha AND kind = 'merge' AND status IN ('allowed','denied')
         ORDER BY decided_at DESC, rowid DESC LIMIT 1)`,
      { taskId, headSha },
    );

  const machines = (): MachineRecord[] => many(decodeMachine, `${MACHINES} ORDER BY m.revoked_at IS NOT NULL, m.paired_at, m.rowid`);
  const machineAccounts = (machineId: Id): MachineAccountRecord[] =>
    many(machineAccountsTable.decode, `SELECT ${machineAccountsTable.select('a')} FROM machine_accounts a WHERE a.machine_id = @machineId ORDER BY a.rowid`, { machineId });

  const openQuestions = ({ projectId, audience, sessionId }: Parameters<Reader['openQuestions']>[0]): QuestionRecord[] =>
    many(
      questionsTable.decode,
      `${QUESTIONS} ${where(
        'q.answered_at IS NULL',
        projectId !== undefined && 'q.project_id = @projectId',
        audience !== undefined && 'q.audience = @audience',
        sessionId !== undefined && 'q.session_id = @sessionId',
        projectId === undefined && sessionId === undefined && inUse('q.project_id'),
      )} ORDER BY q.created_at, q.rowid`,
      { projectId, audience, sessionId },
    );

  const question = (id: Id): QuestionRecord | null => one(questionsTable.decode, `${QUESTIONS} WHERE q.id = @id`, { id });
  const brainStatus = (projectId: Id): BrainStatus => {
    const status = sql.value<string>('SELECT status FROM brain_status WHERE project_id = @projectId', { projectId });
    return status === undefined ? NOT_INDEXED : (JSON.parse(status) as BrainStatus);
  };
  const latestSeq = (): number => sql.value<number>("SELECT seq FROM sqlite_sequence WHERE name = 'events'") ?? 0;
  const position = () => ({ seq: latestSeq(), epoch });

  const byIds = <R>(decode: (row: unknown) => R, select: string, alias: string, ids: Id[]): R[] =>
    ids.length === 0 ? [] : many(decode, `${select} WHERE ${alias}.id IN (SELECT value FROM json_each(@ids))`, { ids: jsonList(ids) });

  return {
    project: id => {
      const row = projectRow(id);
      return row && projectRecordOf(row);
    },
    projectByPath: rootPath => {
      const row = one(decodeProject, `${PROJECT_SELECT} WHERE p.root_path = @rootPath`, { rootPath });
      return row && projectRecordOf(row);
    },
    projects: (): ProjectRecord[] => projectRows().map(projectRecordOf),
    projectView: id => {
      const row = projectRow(id);
      return row && projectViewOf(row);
    },

    account,
    accountByIdentity: (provider, auth, identity) =>
      one(
        accountsTable.decode,
        `${ACCOUNTS} WHERE a.provider = @provider AND a.auth = @auth AND a.identity = @identity AND a.removed_at IS NULL`,
        { provider, auth, identity },
      ),
    accounts,
    accountView: id =>
      sql.consistent(() => {
        const found = account(id);
        return found && (viewAccounts([found])[0] ?? null);
      }),
    accountViews: () => sql.consistent(() => viewAccounts(accounts())),
    quotaReadings: accountId => readings().get(accountId) ?? [],

    role: (projectId, name) => sql.consistent(() => role(projectId, name)),
    roles: projectId => sql.consistent(() => roles(projectId)),

    task: (id): TaskRecord | null => {
      const row = taskRow(id);
      return row && taskRecordOf(row);
    },
    tasks: filter => taskRows(filter).map(taskRecordOf),
    dependents: taskId =>
      sql
        .all<{ id: Id }>(
          'SELECT t.id FROM task_deps d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on = @taskId ORDER BY t.created_at, t.rowid',
          { taskId },
        )
        .map(row => row.id),
    isGoalOver: projectId =>
      sql.value(
        `SELECT 1 FROM projects p WHERE p.id = @projectId AND p.goal_tasks >= 2
           AND NOT EXISTS (${OPEN_TASKS_OF_LEAD})`,
        { projectId },
      ) !== undefined,
    taskView: id => {
      const row = taskRow(id);
      return row && taskViewOf(row);
    },
    taskDetail: id =>
      sql.consistent(() => {
        const task = taskRow(id);
        if (!task) return null;
        const params = { id, address: `task:${id}` };
        const pictures = one(row => decodePictures((row as { pictures: unknown }).pictures), TASK_PICTURES, { id });
        const requests = many(approvalsTable.decode, `${APPROVALS} WHERE a.task_id = @id AND (a.lead IS NOT NULL OR a.owner_until IS NOT NULL) ORDER BY a.created_at DESC, a.rowid DESC LIMIT ${MAX_REQUESTS}`, params).reverse();
        return {
          ...(pictures && { pictures }),
          task: taskViewOf(task),
          brief: task.brief,
          acceptance: task.acceptance,
          baseSha: task.baseSha,
          submissionSummary: task.submission?.summary ?? null,
          report: task.submission?.report === undefined ? null : { id: task.submission.turnId, text: task.submission.report },
          handoff: task.handoff,
          gateRuns: many(gateRunsTable.decode, `${GATE_RUNS} WHERE g.task_id = @id ORDER BY g.started_at, g.rowid`, params).map(gateRunViewOf),
          sessions: sessionRows('s.task_id = @id', params).map(sessionViewOf),
          // Asked by its worker, or by the lead about it.
          questions: questionViews(
            many(
              questionsTable.decode,
              `${QUESTIONS} WHERE q.id IN (
                 SELECT q2.id FROM questions q2 JOIN sessions s ON s.id = q2.session_id WHERE s.task_id = @id
                 UNION SELECT question_id FROM holds WHERE task_id = @id AND question_id IS NOT NULL)
               ORDER BY q.created_at, q.rowid`,
              params,
            ),
          ),
          messages: many(
            decodeMessage,
            `${MESSAGES} WHERE m.task_id = @id OR m.recipient = @address OR m.sender = @address ORDER BY m.created_at, m.rowid`,
            params,
          ).map(messageViewOf),
          ...(requests.length > 0 && { requests }),
        };
      }),

    session: id => sessionRecord('s.id = @id', { id }),
    toolOutput: (turnId, callId) => {
      const row = sql.get<{ text: string; isCut: number }>('SELECT text, is_cut AS isCut FROM tool_outputs WHERE turn_id = @turnId AND call_id = @callId', { turnId, callId });
      return row ? { text: row.text, isCut: row.isCut === 1 } : null;
    },
    openLeadSession: projectId => openRoleSession(projectId, LEAD_ROLE),
    openRoleSession,
    lastLeadSession: projectId => lastRoleSession(projectId, LEAD_ROLE),
    lastRoleSession,
    openTaskSession: taskId => sessionRecord('s.task_id = @taskId AND s.ended_at IS NULL', { taskId }),
    sessionByTokenHash: tokenHash => sessionRecord('s.token_hash = @tokenHash', { tokenHash }),
    sessionView: id => {
      const row = sessionRow('s.id = @id', { id });
      return row && sessionViewOf(row);
    },
    sessionViews: ({ projectId, archived, query }) => {
      const text = query?.trim() ?? '';
      const matches = `(instr(fold(s.title), fold(@text)) > 0
        OR EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND instr(fold(m.body), fold(@text)) > 0)
        OR EXISTS (SELECT 1 FROM turns r JOIN messages m ON m.delivered_turn = r.id WHERE r.session_id = s.id AND instr(fold(m.body), fold(@text)) > 0))`;
      return sessionRows(
        `s.project_id = @projectId AND s.archived_at IS ${archived ? 'NOT NULL' : 'NULL'}${text ? ` AND ${matches}` : ''}`,
        { projectId, text },
      )
        .reverse()
        .map(sessionViewOf);
    },

    turn: id => one(turnsTable.decode, `${TURNS} WHERE r.id = @id`, { id }),
    // Without the filter for removed projects: at startup every turn left over has to be found.
    runningTurns: ({ accountId, projectId } = {}): TurnRecord[] =>
      many(
        turnsTable.decode,
        `${TURNS} JOIN sessions s ON s.id = r.session_id ${where(
          "r.state = 'running'",
          accountId !== undefined && 's.account_id = @accountId',
          projectId !== undefined && 's.project_id = @projectId',
        )} ORDER BY r.started_at, r.rowid`,
        { accountId, projectId },
      ),
    runningTurn: sessionId => one(turnsTable.decode, `${TURNS} WHERE r.session_id = @sessionId AND r.state = 'running'`, { sessionId }),
    lastTurn: sessionId =>
      one(turnsTable.decode, `${TURNS} WHERE r.session_id = @sessionId ORDER BY r.rowid DESC LIMIT 1`, { sessionId }),
    leadTurnsInARow: projectId => sql.value<number>('SELECT lead_turns FROM projects WHERE id = @projectId', { projectId }) ?? 0,
    roleAnswersInARow: projectId => sql.value<number>('SELECT lead_answers FROM projects WHERE id = @projectId', { projectId }) ?? 0,
    roleChat: (projectId, role): RoleChat => {
      const row = sql.get<Omit<RoleChat, 'role' | 'wait'> & { wait: string }>(
        `SELECT paused_reason AS pausedReason, wait, not_before AS notBefore, turns AS turnsInARow
         FROM role_chats WHERE project_id = @projectId AND role = @role`,
        { projectId, role },
      );
      if (!row) return { role, pausedReason: null, wait: [], notBefore: null, turnsInARow: 0 };
      return { ...row, role, wait: JSON.parse(row.wait) as WaitReason[] };
    },
    spentUsd: (accountId, since) =>
      sql.value<number>(
        `SELECT coalesce(sum(r.cost_usd), 0) FROM turns r JOIN sessions s ON s.id = r.session_id
         WHERE r.cost_usd IS NOT NULL AND r.ended_at >= @since AND s.account_id = @accountId`,
        { accountId, since },
      ) ?? 0,
    projectUsage: projectId => readProjectUsage(sql, projectId),

    message: id => one(decodeMessage, `${MESSAGES} WHERE m.id = @id`, { id }),
    messageByKey: key => one(decodeMessage, `${MESSAGES} WHERE m.idempotency_key = @key`, { key }),
    turnMessages: turnId => many(decodeMessage, `${MESSAGES} WHERE m.delivered_turn = @turnId ORDER BY m.rowid`, { turnId }),
    pendingMessages: (projectId, recipient): MessageRecord[] =>
      many(
        decodeMessage,
        `${MESSAGES} WHERE m.project_id = @projectId AND m.recipient = @recipient AND m.delivered_turn IS NULL ORDER BY m.rowid`,
        { projectId, recipient },
      ),
    inboxes: () => readInboxes(sql).map(({ projectId, recipient, count, wakeAt }) => ({ projectId, recipient, count, wakeAt })),

    picture: id => one(picturesTable.decode, `${PICTURES} WHERE p.id = @id AND ${inUse('p.project_id')}`, { id }),
    pictures: ownerIds =>
      ownerIds.length === 0
        ? []
        : many(
            picturesTable.decode,
            `${PICTURES} WHERE p.message_id IN (SELECT value FROM json_each(@ids)) OR p.task_id IN (SELECT value FROM json_each(@ids)) ORDER BY p.rowid`,
            { ids: jsonList(ownerIds) },
          ),
    video: id => one(videosTable.decode, `${VIDEOS} WHERE v.id = @id AND ${inUse('v.project_id')}`, { id }),
    videoSheets: id =>
      many(
        picturesTable.decode,
        `${PICTURES} JOIN (SELECT message_id, task_id FROM pictures WHERE video_id = @id ORDER BY rowid LIMIT 1) f
          ON p.message_id IS f.message_id AND p.task_id IS f.task_id WHERE p.video_id = @id ORDER BY p.rowid`,
        { id },
      ),
    sessionVideos: sessionId =>
      many(
        videosTable.decode,
        `${VIDEOS} JOIN sessions s ON s.id = @sessionId WHERE v.project_id = s.project_id AND EXISTS (
          SELECT 1 FROM pictures p LEFT JOIN messages m ON m.id = p.message_id WHERE p.video_id = v.id
            AND (p.task_id = s.task_id OR m.delivered_turn IN (SELECT id FROM turns WHERE session_id = s.id) OR (m.recipient = 'task:' || s.task_id AND m.delivered_turn IS NOT NULL)))
          ORDER BY v.rowid`,
        { sessionId },
      ),
    videoIds: () => sql.all<{ id: Id }>('SELECT id FROM videos').map(({ id }) => id),
    seenPicture: id => one(seenPicturesTable.decode, `SELECT ${seenPicturesTable.select('p')} FROM seen_pictures p WHERE p.id = @id AND ${inUse('p.project_id')}`, { id }),
    pictureIds: () => sql.all<{ id: Id }>('SELECT id FROM pictures UNION ALL SELECT id FROM seen_pictures').map(({ id }) => id),

    question,
    questionView: id =>
      sql.consistent(() => {
        const found = question(id);
        return found && (questionViews([found])[0] ?? null);
      }),
    openQuestions,
    turnQuestions: turnId => many(questionsTable.decode, `${QUESTIONS} WHERE q.turn_id = @turnId ORDER BY q.created_at, q.rowid`, { turnId }),

    hold: id => one(holdsTable.decode, `${HOLDS} WHERE h.id = @id`, { id }),
    activeHolds,
    expiredHolds: now =>
      many(holdsTable.decode, `${HOLDS} WHERE h.released_at IS NULL AND h.expires_at <= @now ORDER BY h.created_at, h.rowid`, { now }),

    approval: id => one(approvalsTable.decode, `${APPROVALS} WHERE a.id = @id`, { id }),
    pendingApprovals,
    away: (projectId, since) => {
      const items = [
        ...many(
          approvalsTable.decode,
          `${APPROVALS} WHERE a.project_id = @projectId AND a.decided_at >= @since AND (a.lead IS NOT NULL OR a.unanswered = 1)
             AND a.task_id IS NOT NULL AND (a.unanswered = 1 OR a.lead ->> '$.did' IN ('allowed','denied')) ORDER BY a.decided_at DESC, a.rowid DESC`,
          { projectId, since },
        ).map(({ id, taskId, title, status, decidedAt, lead, unanswered }): AwayItem => ({
          kind: 'request', id, at: decidedAt as Ms, projectId, taskId: taskId as Id, taskTitle: titleOf(taskId as Id), title,
          did: status === 'allowed' ? 'allowed' : 'declined', by: unanswered ? 'nobody' : 'lead', reason: unanswered ? null : (lead?.reason ?? null),
        })),
        ...sql
          .all<{ id: Id; title: string; at: Ms; yes: string | null }>(
            `SELECT id, title, state_since AS at, merge_yes AS yes FROM tasks WHERE project_id = @projectId AND state = 'merged' AND state_since >= @since`,
            { projectId, since },
          )
          .map(({ id, title, at, yes }): AwayItem => {
            const { by, reason } = yes === null ? { by: null, reason: null } : (JSON.parse(yes) as MergeYes);
            return { kind: 'merged', id, at, projectId, taskId: id, taskTitle: title, by, reason };
          }),
      ].sort((a, b) => b.at - a.at);
      return { items: items.slice(0, MAX_AWAY_ITEMS), count: items.length };
    },
    mergeApproval,
    pushWish: (taskId, headSha) => {
      // The last decision counts here too.
      const wish = sql.value<string | null>(
        `SELECT a.push_wish FROM approvals a WHERE a.status = 'allowed' AND a.id = (
           SELECT id FROM approvals WHERE task_id = @taskId AND head_sha = @headSha AND kind = 'merge' AND status IN ('allowed','denied')
           ORDER BY decided_at DESC, rowid DESC LIMIT 1)`,
        { taskId, headSha },
      );
      return typeof wish === 'string' ? (JSON.parse(wish) as PushChoice) : null;
    },
    push: projectId =>
      one(pushesTable.decode, `SELECT ${pushesTable.select('p')} FROM pushes p WHERE p.project_id = @projectId`, { projectId }) ??
      { projectId, due: null, id: null, choice: null, by: null, state: 'idle', attempts: 0, notBefore: null, failure: null },

    commandRules: projectId =>
      many(commandRulesTable.decode, `${COMMAND_RULES} WHERE r.project_id = @projectId ORDER BY r.created_at DESC, r.rowid DESC`, { projectId }),
    isCommandAllowed: (projectId, { shell, folder, command }) =>
      sql.value('SELECT 1 FROM command_rules WHERE project_id = @projectId AND shell = @shell AND folder = @folder AND command = @command', {
        projectId,
        shell,
        folder,
        command,
      }) !== undefined,

    commandRule: id => one(commandRulesTable.decode, `${COMMAND_RULES} WHERE r.id = @id`, { id }),

    gateRun: id => one(gateRunsTable.decode, `${GATE_RUNS} WHERE g.id = @id`, { id }),
    gateRuns: ({ taskId, sha, phase, configHash }): GateRunRecord[] =>
      many(
        gateRunsTable.decode,
        `${GATE_RUNS} ${where(
          'g.task_id = @taskId',
          sha !== undefined && 'g.commit_sha = @sha',
          phase !== undefined && 'g.phase = @phase',
          configHash !== undefined && 'g.config_hash = @configHash',
        )} ORDER BY g.started_at, g.rowid`,
        { taskId, sha, phase, configHash },
      ),
    runningGateRuns: () => many(gateRunsTable.decode, `${GATE_RUNS} WHERE g.status = 'running' ORDER BY g.started_at, g.rowid`),

    processes: () =>
      sql
        .all<ProcessRecord['ref'] & { kind: ProcessRecord['owner']['kind']; accountId: Id | null; turnId: Id | null; gateRunId: Id | null }>(
          `SELECT pid, started_at AS startedAt, marker, kind, account_id AS accountId, turn_id AS turnId, gate_run_id AS gateRunId
           FROM processes ORDER BY rowid`,
        )
        .map(({ pid, startedAt, marker, kind, accountId, turnId, gateRunId }) => ({
          ref: { pid, startedAt, marker },
          owner: { kind, ...(accountId && { accountId }), ...(turnId && { turnId }), ...(gateRunId && { gateRunId }) },
        })),

    note: id => one(notesTable.decode, `${NOTES} WHERE n.id = @id`, { id }),
    notes: projectId =>
      many(
        notesTable.decode,
        `${NOTES} WHERE n.project_id IS @projectId ${projectId === null ? '' : `AND ${inUse('n.project_id')}`}
         ORDER BY n.pinned DESC, n.created_at DESC, n.rowid DESC`,
        { projectId },
      ),

    brainStatus,
    brainEntries: projectId =>
      sql
        .all<{ path: string; entry: string }>('SELECT path, entry FROM brain_files WHERE project_id = @projectId ORDER BY path', { projectId })
        .map(({ path, entry }) => ({ path, entry: JSON.parse(entry) as unknown })),
    searchBrain: (projectId, match, limit) =>
      sql
        .all<{ path: string; entry: string; score: number }>(
          `SELECT f.path, f.entry, ${BRAIN_SCORE} AS score FROM brain_fts JOIN brain_files f ON f.id = brain_fts.rowid
           WHERE brain_fts MATCH @match AND f.project_id = @projectId ORDER BY score, f.path LIMIT @limit`,
          { projectId, match, limit },
        )
        .map(({ path, entry, score }) => ({ path, entry: JSON.parse(entry) as unknown, score })),

    settings: () => sql.consistent(() => readSettings(sql)),

    toolCallResult: (sessionId, key) => {
      const result = sql.value<string>('SELECT result FROM tool_calls WHERE session_id = @sessionId AND key = @key', { sessionId, key });
      return result === undefined ? null : { result: JSON.parse(result) as unknown };
    },

    device: id => one(devicesTable.decode, `${DEVICES} WHERE d.id = @id`, { id }),
    devices: (): DeviceRecord[] => many(devicesTable.decode, `${DEVICES} ORDER BY d.created_at, d.rowid`),
    deviceByTokenHash: tokenHash =>
      one(devicesTable.decode, `${DEVICES} WHERE d.token_hash = @tokenHash AND d.revoked_at IS NULL`, { tokenHash }),

    machine: id => one(decodeMachine, `${MACHINES} WHERE m.id = @id`, { id }),
    machineByPin: pin => one(decodeMachine, `${MACHINES} WHERE m.pin = @pin AND m.revoked_at IS NULL`, { pin }),
    machines,
    machineAccounts,
    projectHelpers: projectId => projectRow(projectId)?.helpers ?? [],
    sharedProjects: machineId =>
      sql
        .all<{ id: Id }>('SELECT project_id AS id FROM project_machines WHERE machine_id = @machineId ORDER BY rowid', { machineId })
        .map(row => row.id),
    forgets: machineId =>
      sql.all<ForgetRecord>(
        `SELECT machine_id AS machineId, project_id AS projectId, task_id AS taskId, epoch, why, created_at AS createdAt
         FROM machine_forgets WHERE machine_id = @machineId ORDER BY created_at, rowid`,
        { machineId },
      ),
    remoteJob: (machineId, id) => one(remoteJobsTable.decode, `${REMOTE_JOBS} WHERE j.machine_id = @machineId AND j.id = @id`, { machineId, id }),
    openRemoteJobs: ({ machineId, direction, projectId, taskId } = {}) =>
      many(
        remoteJobsTable.decode,
        `${REMOTE_JOBS} ${where(
          'j.ended_at IS NULL',
          machineId !== undefined && 'j.machine_id = @machineId',
          direction !== undefined && 'j.direction = @direction',
          projectId !== undefined && 'j.project_id = @projectId',
          taskId !== undefined && 'j.task_id = @taskId',
        )} ORDER BY j.created_at, j.rowid`,
        { machineId, direction, projectId, taskId },
      ),
    projectCopies: machineId =>
      many(
        projectCopiesTable.decode,
        `SELECT ${projectCopiesTable.select('c')} FROM project_copies c ${where(machineId !== undefined && 'c.machine_id = @machineId')} ORDER BY c.rowid`,
        { machineId },
      ),
    lentSession: (machineId, sessionId) =>
      one(lentSessionsTable.decode, `SELECT ${lentSessionsTable.select('s')} FROM lent_sessions s WHERE s.machine_id = @machineId AND s.session_id = @sessionId`, {
        machineId,
        sessionId,
      }),
    handover: id => one(handoversTable.decode, `${HANDOVERS} WHERE h.id = @id`, { id }),
    handovers: ({ projectId, machineId, open } = {}) =>
      many(
        handoversTable.decode,
        `${HANDOVERS} ${where(
          projectId !== undefined && 'h.project_id = @projectId',
          machineId !== undefined && 'h.machine_id = @machineId',
          open !== undefined && `h.state ${open ? 'NOT IN' : 'IN'} ('done','cancelled')`,
        )} ORDER BY h.created_at DESC, h.rowid DESC`,
        { projectId, machineId },
      ),
    releases: projectId =>
      many(releasesTable.decode, `SELECT ${releasesTable.select('r')} FROM handover_releases r WHERE r.project_id = @projectId ORDER BY r.epoch, r.rowid`, { projectId }),

    departing: (projectId, departure, each) =>
      sql.consistent(() => {
        const project = projectRow(projectId);
        if (!project) throw new OrcError('not_found', `There is no project "${projectId}"`);
        readDeparting(sql, { project, roles: allRoles(projectId), account }, departure, each);
      }),

    events: (after, limit) =>
      sql
        .all<EventRow>(
          `SELECT seq, project_id AS projectId, session_id AS sessionId, type, payload, created_at AS at
           FROM events WHERE seq > @after ORDER BY seq LIMIT @limit`,
          { after, limit },
        )
        .map(storedEventOf),
    latestSeq,
    replayFloor: () => Number(readMeta(sql, 'replayFloor') ?? 0),
    timeline: (sessionId, page) =>
      sql.consistent(() =>
        readTimeline(
          sql,
          {
            messages: ids => byIds(decodeMessage, MESSAGES, 'm', ids),
            turns: ids => byIds(turnsTable.decode, TURNS, 'r', ids),
            questions: ids => questionViews(byIds(questionsTable.decode, QUESTIONS, 'q', ids)),
            approvals: ids => byIds(approvalsTable.decode, APPROVALS, 'a', ids),
            latestSeq,
          },
          sessionId,
          page,
        ),
      ),

    schedulerInput: (now, machine) =>
      sql.consistent(() =>
        readSchedulerInput(
          sql,
          {
            settings: () => readSettings(sql),
            accounts,
            readings,
            blocks,
            projects: projectRows,
            machines,
            machineAccounts,
            isApproved: (taskId, headSha) => mergeApproval(taskId, headSha) !== null,
            readyTasks: () => taskRows({ states: ['ready'] }),
            activeHolds: at => activeHolds({}, at),
          },
          now,
          machine,
        ),
      ),

    overview: now =>
      sql.consistent(() => ({
        ...position(),
        projects: projectRows().map(projectViewOf),
        accounts: viewAccounts(accounts()),
        sessions: sessionRows(`s.ended_at IS NULL AND ${inUse('s.project_id')}`).map(sessionViewOf),
        tasks: taskRows({ states: ['ready', 'running', 'verifying', 'review', 'merging', 'needs_owner'] }).map(taskViewOf),
        holds: activeHolds({}, now).map(holdViewOf),
        approvals: pendingApprovals({}),
        questions: questionViews(openQuestions({ audience: 'owner' })),
        gateRuns: many(
          gateRunsTable.decode,
          `${GATE_RUNS} JOIN tasks t ON t.id = g.task_id WHERE g.status = 'running' AND ${inUse('t.project_id')} ORDER BY g.started_at, g.rowid`,
        ).map(gateRunViewOf),
      })),

    snapshot: (projectId, now) =>
      sql.consistent(() => {
        const project = projectRow(projectId);
        if (!project) return null;
        const sessions = sessionRows('s.project_id = @projectId AND s.archived_at IS NULL', { projectId });
        return {
          ...position(),
          project: projectViewOf(project),
          roles: roles(projectId),
          direct: role(projectId, DIRECT_ROLE),
          rules: project.rules,
          brain: brainStatus(projectId),
          tasks: taskRows({ projectId }).map(taskViewOf),
          sessions: sessions.map(sessionViewOf),
          leadSessionId: sessions.find(session => agentRoleOf(session) === 'lead' && session.endedAt === null)?.id ?? null,
          holds: activeHolds({ projectId }, now).map(holdViewOf),
          approvals: pendingApprovals({ projectId }),
          questions: questionViews(openQuestions({ projectId })),
          gateRuns: many(
            gateRunsTable.decode,
            `${GATE_RUNS} JOIN tasks t ON t.id = g.task_id
             WHERE t.project_id = @projectId AND g.commit_sha IN (t.head_sha, t.merge_sha, t.stack_sha) ORDER BY g.started_at, g.rowid`,
            { projectId },
          ).map(gateRunViewOf),
          queuedMessages: many(
            decodeMessage,
            `${MESSAGES} WHERE m.project_id = @projectId AND m.recipient <> 'owner' AND m.delivered_turn IS NULL ORDER BY m.rowid`,
            { projectId },
          ).map(messageViewOf),
        };
      }),
  };
};
