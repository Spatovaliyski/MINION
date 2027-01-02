import { createHash } from 'node:crypto';
import {
  accountKeyText,
  AUTO_MODEL,
  DIRECT_ROLE,
  REVIEWER_ROLE,
  LEAD_ROLE,
  MESSAGE_BATCH_MS,
  modelFor,
  REQUEST_BATCH_MS,
  REQUEST_KEY,
  roleChatId,
  roleOf,
  shownMachineNames,
  type AccountRecord,
  type AccountState,
  type AwayReason,
  type Candidate,
  type HelperState,
  type HoldRecord,
  type Id,
  type Inbox,
  type MachineAccountRecord,
  type MachineLimits,
  type MachineRecord,
  type Ms,
  type QuotaReading,
  type RoleBinding,
  type SchedulerInput,
  type Settings,
  type TaskState,
  type WaitReason,
} from '@orc/contracts';
import { jsonList, type Sql } from './sql.ts';
import type { ProjectRow, TaskRow } from './tables.ts';

const HOUR: Ms = 3_600_000;

export const groupBy = <T, K>(rows: Iterable<T>, keyOf: (row: T) => K): Map<K, T[]> => {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
};

type InboxRow = Omit<Inbox, 'wakeAt'> & { oldestWaking: Ms | null; oldestPrompt: Ms | null; oldestRequest: Ms | null; notBefore: Ms | null };
/** `notBefore`: the back-off of the lead or of a role's conversation. A task has its own. */
export type WaitingInbox = Inbox & Pick<InboxRow, 'oldestWaking' | 'notBefore'>;

/** Sorted by the message that has waited longest. */
export const readInboxes = (sql: Sql): WaitingInbox[] =>
  sql
    .all<InboxRow>(
      `SELECT m.project_id AS projectId, m.recipient, count(*) AS count,
         min(CASE WHEN m.wakes = 1 THEN m.created_at END) AS oldestWaking,
         min(CASE WHEN m.wakes = 1 AND (m.sender = 'owner' OR m.recipient = @reviewer) THEN m.created_at END) AS oldestPrompt,
         min(CASE WHEN m.wakes = 1 AND m.idempotency_key LIKE @request THEN m.created_at END) AS oldestRequest,
         CASE WHEN m.recipient = 'lead' THEN p.lead_not_before ELSE c.not_before END AS notBefore
       FROM messages m JOIN projects p ON p.id = m.project_id
         LEFT JOIN role_chats c ON c.project_id = m.project_id AND m.recipient = 'role:' || c.role
       WHERE m.delivered_turn IS NULL AND m.recipient <> 'owner' AND p.archived_at IS NULL
       GROUP BY m.project_id, m.recipient
       ORDER BY min(m.created_at), min(m.rowid)`,
      // Each change is reviewed by itself, so there is nothing to collect.
      { request: `${REQUEST_KEY}%`, reviewer: `role:${REVIEWER_ROLE}` },
    )
    .map(({ oldestPrompt, oldestRequest, ...row }) => {
      let wakeAt =
        row.oldestWaking === null ? null : Math.min(row.oldestWaking + MESSAGE_BATCH_MS, oldestPrompt ?? Infinity, oldestRequest === null ? Infinity : oldestRequest + REQUEST_BATCH_MS);
      if (wakeAt !== null) wakeAt = Math.max(wakeAt, row.notBefore ?? 0);
      return { ...row, wakeAt };
    });

const countPerAccount = (sql: Sql, text: string): Map<Id, number> =>
  new Map(sql.all<{ accountId: Id; running: number }>(text).map(row => [row.accountId, row.running]));

/** Every running turn, lead turns included. */
export const readRunningTurns = (sql: Sql): Map<Id, number> =>
  countPerAccount(
    sql,
    `SELECT s.account_id AS accountId, count(*) AS running FROM turns r JOIN sessions s ON s.id = r.session_id
     WHERE r.state = 'running' GROUP BY s.account_id`,
  );

/**
 * Worker sessions that use a place on their account: those with a running turn, and those of a
 * running task, whose turn may not have started because the worktree is still being prepared.
 */
export const readWorkers = (sql: Sql): Map<Id, number> =>
  countPerAccount(
    sql,
    `WITH busy AS (
       SELECT s.account_id, s.id FROM turns r JOIN sessions s ON s.id = r.session_id WHERE r.state = 'running' AND s.task_id IS NOT NULL
       UNION
       SELECT s.account_id, s.id FROM tasks t JOIN sessions s ON s.task_id = t.id AND s.ended_at IS NULL WHERE t.state = 'running'
       -- What an agent does here for another main counts on its account as well.
       UNION ALL
       SELECT account_id, id FROM remote_jobs WHERE direction = 'in' AND state = 'running' AND account_id IS NOT NULL)
     SELECT account_id AS accountId, count(*) AS running FROM busy GROUP BY account_id`,
  );

/**
 * Worker slots in use, by project and by computer: null is this one. A project that was removed is in it too, while its
 * last agents are still being stopped.
 */
const readWorkerSlots = (sql: Sql): { projects: Map<Id, number>; machines: Map<Id | null, number> } => {
  const rows = sql.all<{ projectId: Id; machineId: Id | null; used: number }>(
    `SELECT project_id AS projectId, machine_id AS machineId, count(*) AS used FROM (
       SELECT project_id, id, machine_id FROM tasks WHERE state = 'running'
       -- A cancelled task still uses its slot until its turn has stopped.
       UNION SELECT s.project_id, s.task_id, r.machine_id FROM turns r JOIN sessions s ON s.id = r.session_id
         WHERE r.state = 'running' AND s.task_id IS NOT NULL
       UNION ALL SELECT t.project_id, g.id, g.machine_id FROM gate_runs g JOIN tasks t ON t.id = g.task_id WHERE g.status = 'running')
     GROUP BY project_id, machine_id`,
  );
  const sumBy = <K>(keyOf: (row: (typeof rows)[number]) => K): Map<K, number> =>
    new Map([...groupBy(rows, keyOf)].map(([key, group]) => [key, group.reduce((sum, { used }) => sum + used, 0)]));
  return { projects: sumBy(row => row.projectId), machines: sumBy(row => row.machineId) };
};

/** Nothing of such a project starts on its own. One that another computer decides about isn't looked at in the first place. */
const blockOf = ({ mainState, mainMachineId }: ProjectRow, names: ReadonlyMap<Id, string>): WaitReason | null => {
  const machine = { until: null, ...(mainMachineId !== null && { machineId: mainMachineId }) };
  const name = (mainMachineId !== null && names.get(mainMachineId)) || 'another computer';
  switch (mainState) {
    case 'moving':
      return { code: 'handover', text: `This project is moving to ${name}`, ...machine };
    case 'arrived':
      return { code: 'handover', text: `This project came from ${name} and waits for your confirmation`, ...machine };
    case 'conflict':
      return { code: 'main_conflict', text: `This computer and ${name} both claim this project. Choose one`, ...machine };
    default:
      return null;
  }
};

const monthStart = (now: Ms, offset: number): Ms => {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
};

export interface SchedulerSources {
  settings(): Settings;
  accounts(): AccountRecord[];
  readings(): Map<Id, QuotaReading[]>;
  blocks(): Map<Id, AccountState['blocked']>;
  projects(): ProjectRow[];
  machines(): MachineRecord[];
  machineAccounts(machineId: Id): MachineAccountRecord[];
  /** The owner has allowed a merge of this commit. */
  isApproved(taskId: Id, headSha: string): boolean;
  readyTasks(): TaskRow[];
  activeHolds(now: Ms): HoldRecord[];
}

/** Runs inside one read transaction. */
export const readSchedulerInput = (sql: Sql, sources: SchedulerSources, now: Ms, machine: MachineLimits): SchedulerInput => {
  const projects = new Map(sources.projects().map(project => [project.id, project]));
  const accountRows = sources.accounts();
  const known = new Set(accountRows.map(account => account.id));
  const readings = sources.readings();
  const blocks = sources.blocks();
  const workers = readWorkers(sql);
  const workerSlots = readWorkerSlots(sql);

  const thisMonth = monthStart(now, 0);
  const nextMonth = monthStart(now, 1);
  // A month has a lot of turns, and most setups have no budget at all.
  const spent = accountRows.some(account => account.monthlyBudgetUsd !== null)
    ? new Map(
        sql
          .all<{ accountId: Id; usd: number }>(
            `SELECT s.account_id AS accountId, sum(r.cost_usd) AS usd FROM turns r JOIN sessions s ON s.id = r.session_id
             WHERE r.cost_usd IS NOT NULL AND r.ended_at >= @since GROUP BY s.account_id`,
            { since: thisMonth },
          )
          .map(row => [row.accountId, row.usd]),
      )
    : new Map<Id, number>();

  const accounts = new Map<Id, AccountState>(
    accountRows.map(account => [
      account.id,
      {
        alias: account.alias,
        enabled: account.enabled,
        signedIn: account.status === 'ready',
        canWrite: account.sandbox !== 'needs_setup',
        running: workers.get(account.id) ?? 0,
        maxParallel: account.maxParallel,
        blocked: blocks.get(account.id) ?? [],
        readings: readings.get(account.id) ?? [],
        budgetBlockedUntil:
          account.auth === 'api_key' && account.monthlyBudgetUsd !== null && (spent.get(account.id) ?? 0) >= account.monthlyBudgetUsd
            ? nextMonth
            : null,
        limitedUntil: account.limitedUntil,
      },
    ]),
  );

  const linked = sources.machines();
  const names = shownMachineNames(linked.toSorted((a, b) => a.pairedAt - b.pairedAt));
  const machines = new Map<Id, HelperState>();
  const away = new Map<Id, { name: string; why: AwayReason }>();
  for (const { id, revokedAt } of linked) {
    if (revokedAt !== null) continue;
    const offer = machine.helpers?.get(id);
    if (!offer) {
      away.set(id, { name: names.get(id) ?? id, why: machine.away?.get(id) ?? 'offline' });
      continue;
    }
    const there = new Map(sources.machineAccounts(id).map(account => [account.accountKey, account]));
    const usable = new Map<Id, AccountState>();
    for (const account of accountRows) {
      const text = accountKeyText(account);
      const same = text === null ? undefined : there.get(createHash('sha256').update(text).digest('hex'));
      const here = accounts.get(account.id);
      if (!same || !here) continue;
      usable.set(account.id, {
        ...here,
        signedIn: same.signedIn,
        canWrite: same.canWrite,
        // What failed to start here says nothing about a program that is installed there.
        blocked: [],
        readings: [...here.readings, ...same.readings.map(reading => ({ ...reading, source: 'helper' }))],
        limitedUntil: same.limitedUntil === null ? here.limitedUntil : Math.max(same.limitedUntil, here.limitedUntil ?? 0),
      });
    }
    // It may not have said yet that it has begun what it was given last.
    const free = Math.max(0, Math.min(offer.free, offer.slots - (workerSlots.machines.get(id) ?? 0)));
    machines.set(id, { name: names.get(id) ?? id, offer: { ...offer, free }, accounts: usable });
  }

  // The cap stops agents that wake each other. Every turn of the agent that works without the team was asked
  // for by the owner, so it neither counts nor is stopped.
  const recentTurns = groupBy(
    sql.all<{ projectId: Id; startedAt: Ms }>(
      `SELECT s.project_id AS projectId, r.started_at AS startedAt FROM turns r JOIN sessions s ON s.id = r.session_id
       WHERE r.started_at > @since AND NOT (s.task_id IS NULL AND s.role = @direct) ORDER BY r.started_at`,
      { since: now - HOUR, direct: DIRECT_ROLE },
    ),
    row => row.projectId,
  );
  // Dispatched, but the worktree is still being prepared. Without these, every pass until then would
  // give the same last turn away again. A turn whose work is being committed is briefly counted
  // twice, which only errs on the side of the cap.
  const starting = new Map(
    sql
      .all<{ projectId: Id; count: number }>(
        `SELECT t.project_id AS projectId, count(*) AS count FROM tasks t
         WHERE t.state = 'running' AND NOT EXISTS (
           SELECT 1 FROM sessions s JOIN turns r ON r.session_id = s.id AND r.state = 'running' WHERE s.task_id = t.id)
         GROUP BY t.project_id`,
      )
      .map(row => [row.projectId, row.count]),
  );
  const caps = new Map(
    [...projects.values()].map(project => {
      const recent = recentTurns.get(project.id) ?? [];
      const used = recent.length + (starting.get(project.id) ?? 0);
      const over = Math.max(0, used - project.maxTurnsPerHour);
      // With turns left this is when the next one comes back, for when this round uses them up.
      const next = recent[over];
      const block = blockOf(project, names);
      return [
        project.id,
        {
          turnsLeft: Math.max(0, project.maxTurnsPerHour - used),
          capResetsAt: next ? next.startedAt + HOUR : null,
          workersRunning: workerSlots.projects.get(project.id) ?? 0,
          ...(project.helpers.length > 0 && { helpers: project.helpers.map(({ machineId }) => machineId) }),
          ...(project.runsOn !== 'auto' && { runsOn: project.runsOn }),
          ...(block && { block }),
        },
      ];
    }),
  );

  const roleKey = (row: { projectId: Id; role: string }): string => `${row.projectId}/${row.role}`;
  const roles = new Map(
    sql
      .all<Pick<Candidate, 'projectId' | 'access'> & { role: string; title: string; active: 0 | 1 }>('SELECT project_id AS projectId, name AS role, title, access, active FROM roles')
      .map(row => [roleKey(row), row]),
  );
  const bindings = groupBy(
    sql.all<RoleBinding & { projectId: Id; role: string }>(
      'SELECT project_id AS projectId, role, account_id AS accountId, rank, model FROM role_bindings ORDER BY rank',
    ),
    roleKey,
  );
  const models = new Map(accountRows.map(account => [account.id, account.models]));
  /** `taskModel` is null without a task: there is nothing to choose a model for. */
  const bindingsOf = (projectId: Id, role: string, taskModel: string | null): Candidate['bindings'] => {
    const rows = (bindings.get(roleKey({ projectId, role })) ?? []).map(({ accountId, model }) => ({
      accountId,
      isAuto: model === AUTO_MODEL,
      model: modelFor(model, taskModel, models.get(accountId) ?? []),
    }));
    // By the role's order alone, a model of its second account would hardly ever be used. Where no
    // account is on Auto, a model chosen earlier must not change that order.
    const chosen = rows.some(({ isAuto, model }) => isAuto && model !== null) ? taskModel : null;
    const isChosen = ({ model }: { model: string | null }): boolean => chosen !== null && model === chosen;
    return [...rows.filter(isChosen), ...rows.filter(row => !isChosen(row))].map(({ accountId, model }, rank) => ({ accountId, rank, model }));
  };
  /** An account that was removed can't be waited for, so its session binds nobody. */
  const bound = (accountId: Id | null): Id | null => (accountId !== null && known.has(accountId) ? accountId : null);

  const tasks = sources.readyTasks();
  const holds = groupBy(sources.activeHolds(now), hold => hold.taskId ?? hold.projectId);
  const deps = groupBy(
    sql.all<{ taskId: Id; id: Id; title: string; state: TaskState; backlog: 0 | 1 }>(
      `SELECT d.task_id AS taskId, t.id, t.title, t.state, t.backlog FROM task_deps d JOIN tasks t ON t.id = d.depends_on
       WHERE d.task_id IN (SELECT value FROM json_each(@ids)) AND t.state NOT IN ('merged','accepted','closed') ORDER BY d.rowid`,
      { ids: jsonList(tasks.map(task => task.id)) },
    ),
    row => row.taskId,
  );

  // The lead and the conversations with other roles, by project and role.
  const chats = new Map(
    sql
      .all<{ projectId: Id; role: string; accountId: Id; running: 0 | 1 }>(
        `SELECT s.project_id AS projectId, s.role, s.account_id AS accountId,
           EXISTS (SELECT 1 FROM turns r WHERE r.session_id = s.id AND r.state = 'running') AS running
         FROM sessions s WHERE s.task_id IS NULL AND s.ended_at IS NULL`,
      )
      .map(row => [roleKey(row), row]),
  );

  const paused = new Map(
    sql
      .all<{ projectId: Id; role: string; reason: string }>(
        'SELECT project_id AS projectId, role, paused_reason AS reason FROM role_chats WHERE paused_reason IS NOT NULL',
      )
      .map(row => [roleKey(row), row.reason]),
  );

  const candidates: Candidate[] = [];
  for (const inbox of readInboxes(sql)) {
    const project = projects.get(inbox.projectId);
    const adviser = roleOf(inbox.recipient);
    const role = adviser ?? (inbox.recipient === 'lead' ? LEAD_ROLE : null);
    if (role === null || inbox.wakeAt === null || inbox.oldestWaking === null || !project || project.mainState === 'elsewhere') continue;
    const key = roleKey({ projectId: project.id, role });
    const chat = chats.get(key);
    // A role that was deleted can't answer any more.
    if (chat?.running || (adviser !== null && !roles.has(key))) continue;
    const isDirect = adviser === DIRECT_ROLE;
    candidates.push({
      lane: adviser === null ? 'lead' : isDirect ? 'direct' : 'role',
      id: adviser === null ? project.id : roleChatId(project.id, adviser),
      projectId: project.id,
      // Whatever a role may do in a task, here it only reads. So an account without a sandbox will do.
      access: isDirect ? 'write' : 'read',
      fullAccess: project.approvalMode === 'full',
      priority: 0,
      // The message that has waited longest, so that no project's lead is always last.
      createdAt: inbox.oldestWaking,
      notBefore:
        inbox.wakeAt > now ? { at: inbox.wakeAt, why: inbox.wakeAt === inbox.notBefore ? 'backoff' : 'batching' } : null,
      pausedReason: adviser === null ? project.leadPausedReason : (paused.get(key) ?? null),
      isOff: roles.get(key)?.active === 0,
      boundAccountId: bound(chat?.accountId ?? null),
      // The fresh review has none of its own.
      bindings: bindingsOf(project.id, role === REVIEWER_ROLE ? LEAD_ROLE : role, null),
      holds: [],
      unmergedDeps: [],
    });
  }
  for (const task of tasks) {
    const project = projects.get(task.projectId);
    if (project?.mainState === 'elsewhere') continue;
    const role = roles.get(roleKey(task));
    const makers = task.fromHelper && !(task.headSha !== null && sources.isApproved(task.id, task.headSha)) ? task.makers : [];
    const isThere = task.machineId !== null || makers.length > 0;
    /** Somebody chose, so it has to wait where nothing can take it, instead of starting here. */
    const isChosen = task.runsOn !== null || project?.runsOn === 'helpers';
    // A folder that is here may have changes nobody has committed, so its task stays with it.
    const canGo = isThere || (project !== undefined && (project.helpers.length > 0 || isChosen) && (task.kind === 'report' || task.worktree === null));
    candidates.push({
      lane: 'worker',
      id: task.id,
      projectId: task.projectId,
      // As its turn will run, so an account that can't write yet can still do it.
      access: task.kind === 'report' ? 'read' : (role?.access ?? 'write'),
      fullAccess: project?.approvalMode === 'full',
      priority: task.priority,
      createdAt: task.createdAt,
      notBefore: task.notBefore !== null && task.notBefore > now ? { at: task.notBefore, why: 'backoff' } : null,
      pausedReason: null,
      isOff: role?.active === 0,
      boundAccountId: bound(task.openAccountId),
      bindings: bindingsOf(task.projectId, task.role, task.model),
      holds: [...(holds.get(task.id) ?? []), ...(holds.get(task.projectId) ?? [])].map(({ id, kind, reason, expiresAt }) => ({
        id,
        kind,
        reason,
        expiresAt,
      })),
      unmergedDeps: (deps.get(task.id) ?? []).map(({ id, title, state, backlog }) => ({ id, title, state, ...(backlog === 1 && { backlog: true }) })),
      ...(task.backlog && { backlog: true }),
      ...(canGo && { kind: task.kind, role: task.role }),
      ...(canGo && role && { roleTitle: role.title }),
      ...(task.runsOn !== null && { runsOn: task.runsOn }),
      ...(task.machineId !== null && { machineId: task.machineId }),
      ...(makers.length > 0 && { makers }),
    });
  }

  const talking = sql.get<{ all: number; advisers: number }>(
    `SELECT count(*) AS "all", count(CASE WHEN s.role NOT IN ('lead', @direct) THEN 1 END) AS advisers
     FROM turns r JOIN sessions s ON s.id = r.session_id WHERE r.state = 'running' AND s.task_id IS NULL`,
    { direct: DIRECT_ROLE },
  );
  // What this computer does for another main uses its slots like its own work.
  const lent = sql.value<number>("SELECT count(*) FROM remote_jobs WHERE direction = 'in' AND state = 'running'") ?? 0;
  const workersRunning = (workerSlots.machines.get(null) ?? 0) + lent;

  return {
    candidates,
    accounts,
    projects: caps,
    slots: { lead: { total: machine.leadSlots, inUse: talking?.all ?? 0, advisers: talking?.advisers ?? 0 }, worker: { total: machine.workerSlots, inUse: workersRunning } },
    ...(machines.size > 0 && { machines }),
    ...(away.size > 0 && { away }),
    resourceBlock: machine.resourceBlock,
    sessionAffinityMs: sources.settings().general.sessionAffinityMinutes * 60_000,
    now,
  };
};
