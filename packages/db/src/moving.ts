import {
  DEFAULT_MAX_PARALLEL,
  LEAD_ROLE,
  OrcError,
  THIS_COMPUTER,
  type AccountRecord,
  type AgentAddress,
  type Arrival,
  type Departure,
  type EventMap,
  type EventType,
  type HandoverRow,
  type Id,
  type Role,
} from '@orc/contracts';
import { jsonList, type Sql, type Table } from './sql.ts';
import {
  accountsTable,
  decodeTask,
  gateRunsTable,
  holdsTable,
  messagesTable,
  notesTable,
  picturesTable,
  projectsTable,
  questionsTable,
  seenPicturesTable,
  sessionsTable,
  TASK_SELECT,
  tasksTable,
  turnsTable,
  type ProjectRow,
} from './tables.ts';
import { rowKeyOf } from './timeline.ts';

/**
 * A project that goes to another main, as rows, and how they become one here. Rows have no folder, path, token, approval or merge, see
 * `handoverRowSchema`: the importer sets them itself, and nothing that the other computer wrote can change that.
 */

type Row<N extends HandoverRow['row']> = Extract<HandoverRow, { row: N }>;

/** What began, and is none of these here, begins again there. */
const STATE_THERE: Partial<Record<string, Row<'task'>['state']>> = { running: 'ready', verifying: 'ready', merging: 'review' };
const OVER: ReadonlySet<string> = new Set(['merged', 'accepted', 'closed', 'cancelled']);
/** What transcripts are made of. The rest of the events says how things once stood. */
const SHOWN: readonly EventType[] = ['message.created', 'question.created', 'turn.started', 'turn.text', 'turn.tool'];
/** In place of the account of the old main, whose ids mean nothing here. */
const NO_ACCOUNT = 'moved';

// Leaving ---------------------------------------------------------------------------------

interface Leaving {
  project: ProjectRow;
  /** With the agent that works without the team. */
  roles: readonly Role[];
  account(id: Id): AccountRecord | null;
}

export const readDeparting = (sql: Sql, { project, roles, account }: Leaving, { to, at, handoffs, accountKeyOf, hasPicture, hasLog }: Departure, each: (row: HandoverRow) => void): void => {
  const projectId = project.id;
  /** In the order they were stored, which is what lists and transcripts go by. */
  const visit = <R>(table: Table<R>, condition: string, take: (row: R & Record<string, unknown>) => void, more = ''): void =>
    sql.each(`SELECT ${table.select('x')}${more} FROM ${table.name} x WHERE ${condition} ORDER BY x.rowid`, { projectId }, row => take(table.decode(row) as R & Record<string, unknown>));
  const inProject = 'x.project_id = @projectId';

  const { id, name, baseBranch, mode, mergePolicy, pushPolicy, approvalMode, copyFiles, leadReviews, agentTodos, maxTurnsPerHour, rules, helperGates, runsOn, doneGoalId, createdAt } = project;
  each({ row: 'project', id, name, baseBranch, mode, mergePolicy, pushPolicy, approvalMode, copyFiles, leadReviews, agentTodos, maxTurnsPerHour, rules, helperGates, ...(runsOn === THIS_COMPUTER && { runsOn }), doneGoalId, createdAt });
  for (const { projectId: _, bindings, ...role } of roles) {
    each({
      row: 'role',
      ...role,
      bindings: bindings.flatMap(({ accountId, ...binding }) => {
        const found = account(accountId);
        const accountKey = found && accountKeyOf(found);
        return found && accountKey ? [{ ...binding, accountKey, provider: found.provider, auth: found.auth, alias: found.alias }] : [];
      }),
    });
  }

  const goals = new Map(sql.all<{ id: Id; goalId: Id | null }>('SELECT id, goal_id AS goalId FROM tasks WHERE project_id = @projectId', { projectId }).map(task => [task.id, task.goalId]));
  sql.each(`${TASK_SELECT} WHERE t.project_id = @projectId ORDER BY t.rowid`, { projectId }, row => {
    const t = decodeTask(row);
    each({
      row: 'task',
      id: t.id,
      role: t.role,
      kind: t.kind,
      title: t.title,
      brief: t.brief,
      acceptance: t.acceptance,
      state: STATE_THERE[t.state] ?? (t.state as Row<'task'>['state']),
      priority: t.priority,
      model: t.model,
      effort: t.effort,
      dependsOn: t.dependsOn,
      planAfter: t.planAfter,
      leadReviews: t.leadReviews,
      ...(t.backlog && { backlog: true as const }),
      ...(t.clearedAt !== null && { clearedAt: t.clearedAt }),
      ...(t.runsOn === to && { runsOn: THIS_COMPUTER }),
      correctivePasses: t.correctivePasses,
      errorCount: t.errorCount,
      nudges: t.nudges,
      interruptions: t.interruptions,
      branch: t.branch,
      baseSha: t.baseSha,
      headSha: t.headSha,
      flags: t.flags,
      handoff: t.handoff,
      submission: t.submission,
      progressNote: t.progressNote,
      lastError: t.lastError,
      goalId: goals.get(t.id) ?? null,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    });
  });

  const keys = new Map<Id, string | null>();
  const keyOf = (accountId: Id): string | null => {
    if (!keys.has(accountId)) {
      const found = account(accountId);
      keys.set(accountId, found && accountKeyOf(found));
    }
    return keys.get(accountId) ?? null;
  };
  // A turn that still runs stays here, and so does its list.
  const hasLeft = (turnId: Id): boolean => sql.value<Id>("SELECT id FROM turns WHERE id = @turnId AND state <> 'running'", { turnId }) !== undefined;
  visit(sessionsTable, inProject, ({ id, taskId, role, accountId, title, handoff, costTotalUsd, context, skills, todo, createdAt, endedAt, archivedAt }) =>
    each({ row: 'session', id, taskId, role, accountKey: keyOf(accountId), title, handoff: handoffs.get(id) ?? handoff, costTotalUsd, context, skills, todo: todo && hasLeft(todo.turnId) ? todo : null, createdAt, endedAt: endedAt ?? at, archivedAt }),
  );
  visit(
    turnsTable,
    "x.state <> 'running' AND x.session_id IN (SELECT id FROM sessions WHERE project_id = @projectId)",
    ({ id, sessionId, prompt, setup, state, errorKind, reason, costUsd, inputTokens, cachedTokens, cacheWriteTokens, outputTokens, startedAt, endedAt, goalId, isReview }) =>
      each({
        row: 'turn',
        id,
        sessionId,
        prompt,
        setup: setup ?? null,
        state: state as Row<'turn'>['state'],
        errorKind,
        reason,
        costUsd,
        usage: inputTokens === null ? null : { inputTokens, cachedTokens: cachedTokens ?? 0, cacheWriteTokens: cacheWriteTokens ?? 0, outputTokens: outputTokens ?? 0 },
        goalId: goalId as Id | null,
        isReview: isReview === 1,
        startedAt,
        endedAt: endedAt ?? at,
      }),
    ', x.goal_id AS goalId, x.review AS isReview',
  );
  visit(messagesTable, inProject, ({ id, idempotencyKey, taskId, sessionId, sender, recipient, body, badge, sourceTurn, sourceBlock, wakes, attempts, deliveredTurn, createdAt }) =>
    each({
      row: 'message',
      id,
      idempotencyKey,
      taskId,
      sessionId,
      sender,
      recipient,
      body,
      badge,
      source: sourceTurn === null ? null : { turnId: sourceTurn, block: sourceBlock ?? '' },
      wakes,
      attempts,
      deliveredTurn,
      createdAt,
    }),
  );
  visit(questionsTable, inProject, ({ projectId: _, ...question }) => each({ row: 'question', ...question }));
  visit(holdsTable, inProject, ({ projectId: _, ...hold }) => each({ row: 'hold', ...hold }));
  visit(gateRunsTable, "x.status <> 'running' AND x.ended_at IS NOT NULL AND x.task_id IN (SELECT id FROM tasks WHERE project_id = @projectId)", ({ logPath, machineId: _, status, endedAt, ...run }) =>
    each({ row: 'gate_run', ...run, status: status as Row<'gate_run'>['status'], endedAt: endedAt!, hasLog: hasLog(logPath) }),
  );
  for (const { role, pausedReason } of project.roleChats) each({ row: 'role_chat', role, pausedReason });
  // A proposal that the owner hasn't seen can't say so there, and must not look like one that they have.
  visit(notesTable, `${inProject} AND x.approved = 1`, ({ projectId: _, author, approved: _a, ...note }) =>
    each({ row: 'note', ...note, author: author.by === 'owner' ? null : { role: author.role, taskId: author.taskId } }),
  );
  visit(picturesTable, inProject, ({ id, messageId, taskId, type, bytes }) => hasPicture(id) && each({ row: 'picture', id, messageId, taskId, seenIn: null, type, bytes, createdAt: null }));
  visit(seenPicturesTable, inProject, ({ id, sessionId, type, bytes, createdAt }) => hasPicture(id) && each({ row: 'picture', id, messageId: null, taskId: null, seenIn: sessionId, type, bytes, createdAt }));

  sql.each<{ seq: number; type: EventType; payload: string; sessionId: Id | null; at: number }>(
    `SELECT seq, type, payload, session_id AS sessionId, created_at AS at FROM events
     WHERE project_id = @projectId AND type IN (SELECT value FROM json_each(@types))
       -- One that was taken back before anybody read it.
       AND (type <> 'message.created' OR EXISTS (SELECT 1 FROM messages m WHERE m.id = payload ->> '$.message.id'))
     ORDER BY seq`,
    { projectId, types: jsonList(SHOWN) },
    ({ payload, ...event }) => {
      const read = JSON.parse(payload) as EventMap[EventType];
      const shown = event.type === 'turn.started' ? { ...read, accountId: NO_ACCOUNT } : read;
      each({ row: 'event', event: { ...event, projectId, payload: shown } as Row<'event'>['event'] });
    },
  );
};

// Arriving --------------------------------------------------------------------------------

/** For conversations whose account nobody has here. It was removed before it came, so nothing can use it. */
const removedAccount = (sql: Sql, { newId, at }: Arrival): Id => {
  const known = sql.value<Id>("SELECT id FROM accounts WHERE home_dir = '' AND removed_at IS NOT NULL LIMIT 1");
  if (known !== undefined) return known;
  const id = newId();
  accountsTable.insert(sql, {
    id, alias: 'An account of another computer', provider: 'claude', auth: 'subscription', homeDir: '', status: 'signed_out', sandbox: 'not_applicable', maxParallel: DEFAULT_MAX_PARALLEL,
    enabled: false, createdAt: at, removedAt: at,
  });
  return id;
};

/** Old rows of the same project, which another computer has gone on with since. */
const dropCopy = (sql: Sql, projectId: Id): Map<Id, number> => {
  // A helper may still know the tasks by these numbers, and takes no lower one.
  const epochs = new Map(sql.all<{ id: Id; runEpoch: number }>('SELECT id, run_epoch AS runEpoch FROM tasks WHERE project_id = @projectId', { projectId }).map(task => [task.id, task.runEpoch]));
  sql.run('DELETE FROM events WHERE project_id = @projectId', { projectId });
  sql.run('DELETE FROM projects WHERE id = @projectId', { projectId });
  return epochs;
};

/** Called inside of a transaction. The rows were checked, and their order is that of `readDeparting`. */
export const storeArrived = (sql: Sql, rows: Iterable<HandoverRow>, arrival: Arrival): void => {
  const { projectId, machineId, epoch, name, rootPath, config, at, accountOf, pictureOf, runOf } = arrival;
  const epochs = dropCopy(sql, projectId);
  const sessionAccounts = new Map<Id, Id>();
  const waiting: { id: Id; dependsOn: readonly Id[] }[] = [];
  let removed: Id | null = null;

  const addRole = ({ name: role, title, access, instructions, reportsTo, contacts, active, bindings }: Row<'role'>): void => {
    sql.run(
      `INSERT INTO roles (project_id, name, title, access, instructions, reports_to, contacts, active)
       VALUES (@projectId, @role, @title, @access, @instructions, @reportsTo, @contacts, @active)`,
      { projectId, role, title, access, instructions, reportsTo, contacts: JSON.stringify(contacts), active: active ? 1 : 0 },
    );
    for (const { accountKey, provider, auth, rank, model, effort } of bindings) {
      const accountId = accountOf(accountKey);
      if (accountId === null) continue;
      // By its key it is the account of this provider and kind, or the foreign key refuses it.
      sql.run(
        `INSERT INTO role_bindings (project_id, role, provider, auth, account_id, rank, model, effort)
         VALUES (@projectId, @role, @provider, @auth, @accountId, @rank, @model, @effort)`,
        { projectId, role, provider, auth, accountId, rank, model, effort: effort ?? null },
      );
    }
  };

  const addTask = ({ row: _, dependsOn, goalId, ...task }: Row<'task'>): void => {
    // Without commits there is nothing that the owner could look at, and nothing to wait for.
    const isForeign = !OVER.has(task.state) && task.headSha !== null;
    tasksTable.insert(sql, { ...task, projectId, fromHelper: isForeign, runEpoch: (epochs.get(task.id) ?? 0) + 1 });
    if (goalId !== null) sql.run('UPDATE tasks SET goal_id = @goalId WHERE id = @id', { id: task.id, goalId });
    // Nobody has approved this work here, whoever made it there.
    if (isForeign) sql.run('INSERT INTO task_makers (task_id, machine_id) VALUES (@id, @machineId)', { id: task.id, machineId });
    if (dependsOn.length > 0) waiting.push({ id: task.id, dependsOn });
  };
  const addDependencies = (): void => {
    for (const { id, dependsOn } of waiting.splice(0)) {
      for (const other of new Set(dependsOn)) sql.run('INSERT INTO task_deps (task_id, depends_on) VALUES (@id, @other)', { id, other });
    }
  };

  const addEvent = ({ event }: Row<'event'>): void => {
    const { type, sessionId } = event;
    let payload = event.payload as EventMap[EventType];
    if (type === 'turn.started') payload = { ...event.payload, accountId: sessionAccounts.get(event.payload.sessionId) ?? NO_ACCOUNT };
    if (type === 'turn.tool' && event.payload.picture) {
      const { picture, ...call } = event.payload;
      const id = pictureOf(picture.id);
      payload = id === null ? call : { ...call, picture: { ...picture, id } };
    }
    if (type === 'message.created') {
      const { pictures = [], ...message } = event.payload.message;
      // The files of videos stay behind, so their sheets arrive as plain pictures.
      const kept = pictures.flatMap(({ video: _video, ...picture }) => {
        const id = pictureOf(picture.id);
        return id === null ? [] : [{ ...picture, id }];
      });
      payload = { message: { ...message, ...(kept.length > 0 && { pictures: kept }) } };
    }
    const rowKey = rowKeyOf(type, payload);
    sql.run(
      `INSERT INTO events (project_id, session_id, type, payload, created_at, row_key, starts_row, final)
       VALUES (@projectId, @sessionId, @type, @payload, @at, @rowKey, NOT EXISTS (SELECT 1 FROM events WHERE row_key = @rowKey), @final)`,
      { projectId, sessionId: sessionId ?? null, type, payload: JSON.stringify(payload), at: event.at, rowKey, final: type === 'turn.text' ? Number(event.payload.final) : null },
    );
  };

  for (const row of rows) {
    if (row.row !== 'task') addDependencies();
    switch (row.row) {
      case 'project': {
        const { baseBranch, mode, leadReviews, agentTodos, maxTurnsPerHour, rules, helperGates, runsOn, createdAt, doneGoalId } = row;
        projectsTable.insert(sql, {
          id: projectId, name, rootPath, baseBranch, mode, leadReviews, agentTodos, maxTurnsPerHour, rules, helperGates, ...(runsOn && { runsOn }), config, createdAt, copyFiles: [],
          mergePolicy: 'manual', pushPolicy: 'ask', approvalMode: 'ask', mainState: 'arrived', mainMachineId: machineId, mainEpoch: epoch,
        });
        sql.run('UPDATE projects SET done_goal_id = @doneGoalId WHERE id = @projectId', { projectId, doneGoalId });
        break;
      }
      case 'role':
        addRole(row);
        break;
      case 'task':
        addTask(row);
        break;
      case 'session': {
        const { row: _, accountKey, ...session } = row;
        const accountId = (accountKey === null ? null : accountOf(accountKey)) ?? (removed ??= removedAccount(sql, arrival));
        sessionAccounts.set(session.id, accountId);
        sessionsTable.insert(sql, { ...session, projectId, accountId });
        break;
      }
      case 'turn': {
        const { row: _, usage, goalId, isReview, ...turn } = row;
        turnsTable.insert(sql, { ...turn, ...usage, machineId });
        sql.run('UPDATE turns SET goal_id = @goalId, review = @review WHERE id = @id', { id: turn.id, goalId, review: isReview ? 1 : 0 });
        break;
      }
      case 'message': {
        const { row: _, source, ...message } = row;
        messagesTable.insert(sql, { ...message, passed: null, projectId, sourceTurn: source?.turnId ?? null, sourceBlock: source?.block ?? null });
        break;
      }
      case 'question': {
        const { row: _, ...question } = row;
        questionsTable.insert(sql, { ...question, askedBy: question.askedBy as AgentAddress, projectId });
        break;
      }
      case 'hold': {
        const { row: _, ...hold } = row;
        // It was about a folder of the old main.
        holdsTable.insert(sql, { ...hold, projectId, releasedAt: hold.releasedAt ?? (hold.kind === 'base_blocked' ? at : null) });
        break;
      }
      case 'gate_run': {
        const { row: _, hasLog: _h, id, ...run } = row;
        gateRunsTable.insert(sql, { ...run, ...runOf(id), machineId });
        break;
      }
      case 'role_chat':
        sql.run('INSERT INTO role_chats (project_id, role, paused_reason) VALUES (@projectId, @role, @pausedReason)', { projectId, role: row.role, pausedReason: row.pausedReason });
        break;
      case 'note': {
        const { row: _, author, ...note } = row;
        notesTable.insert(sql, { ...note, projectId, approved: true, author: author === null ? { by: 'owner' } : { by: 'agent', ...author, projectId, machineId } });
        break;
      }
      case 'picture': {
        const { id: there, messageId, taskId, seenIn, type, bytes, createdAt } = row;
        const id = pictureOf(there);
        if (id === null) break;
        if (seenIn !== null) seenPicturesTable.insert(sql, { id, projectId, sessionId: seenIn, type, bytes, createdAt: createdAt ?? at });
        else picturesTable.insert(sql, { id, projectId, messageId, taskId, type, bytes, failures: 0 });
        break;
      }
      case 'event':
        addEvent(row);
        break;
    }
  }
  addDependencies();
  if (sql.value('SELECT 1 FROM roles WHERE project_id = @projectId AND name = @lead', { projectId, lead: LEAD_ROLE }) === undefined) throw new OrcError('invalid', 'This project has no Manager');
  // The goal that the Manager is at is no row of its own.
  sql.run(
    `UPDATE projects SET goal_id = (SELECT r.goal_id FROM sessions s JOIN turns r ON r.session_id = s.id WHERE s.project_id = @projectId AND s.role = @lead AND s.task_id IS NULL AND r.goal_id IS NOT NULL ORDER BY r.rowid DESC LIMIT 1)
     WHERE id = @projectId`,
    { projectId, lead: LEAD_ROLE },
  );
  sql.run('UPDATE projects SET goal_tasks = (SELECT count(*) FROM tasks t WHERE t.project_id = @projectId AND t.goal_id = projects.goal_id) WHERE id = @projectId', { projectId });
};
