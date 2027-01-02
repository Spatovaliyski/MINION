import { isDeepStrictEqual } from 'node:util';
import {
  agentRoleOf,
  bindingClash,
  DEFAULT_LENDING,
  DEFAULT_MAX_PARALLEL,
  DEFAULT_TURNS_PER_HOUR,
  DIRECT_ROLE,
  eventSchemas,
  HANDOVER_NEXT,
  answerKey,
  askedKey,
  isAnswerKey,
  isEditable,
  LEAD_ROLE,
  MAX_NOTES,
  MAX_START_FAILURES,
  OrcError,
  readingApplies,
  REQUEST_KEY,
  REVIEW_KEY,
  roleAddress,
  taskKindSchema,
  TEAM_TEMPLATE,
  type AccountRecord,
  type Id,
  type MachineRecord,
  type Reader,
  type RemoteJobRecord,
  type RoleInput,
  type SessionRecord,
  type StoredEvent,
  THIS_COMPUTER,
  type TaskKind,
  type TaskState,
  type TurnText,
  type WaitReason,
  type Writer,
  type PictureView,
} from '@orc/contracts';
import { writeMeta } from './meta.ts';
import { storeArrived } from './moving.ts';
import { OPEN_TASKS_OF_LEAD, storedEventOf } from './reader.ts';
import { readRunningTurns, readWorkers } from './scheduler-input.ts';
import { writeSettings } from './settings.ts';
import { jsonList, type Sql } from './sql.ts';
import {
  accountsTable,
  approvalsTable,
  devicesTable,
  gateRunsTable,
  handoversTable,
  holdsTable,
  lentSessionsTable,
  machineAccountsTable,
  machineRowOf,
  machinesTable,
  messagesTable,
  notesTable,
  picturesTable,
  projectsTable,
  pushesTable,
  questionsTable,
  releasesTable,
  remoteJobsTable,
  seenPicturesTable,
  videosTable,
  sessionsTable,
  tasksTable,
  turnsTable,
} from './tables.ts';
import { rowKeyOf } from './timeline.ts';

/** Proposals of agents that wait for the owner, for all projects or for one. Apart from MAX_NOTES, so they can't use up the owner's room. */
const MAX_PROPOSALS = 50;

/** What a Writer has on top of a Reader. */
export type Mutations = Omit<Writer, keyof Reader>;

const missing = (what: string, id: string): OrcError => new OrcError('not_found', `There is no ${what} "${id}"`);
const need = <T>(found: T | null, what: string, id: string): T => {
  if (found === null) throw missing(what, id);
  return found;
};

/** For an agent, or for a slot in which its checks can run. */
const WAITING_STATES: ReadonlySet<TaskState> = new Set<TaskState>(['ready', 'verifying', 'merging']);

/** Always the same text for the same reasons, whatever order the caller's keys have. */
const waitJson = (reasons: WaitReason[]): string =>
  JSON.stringify(
    reasons.map(({ code, text, until, accountId, holdId, machineId, taskIds }) => ({ code, text, until, accountId, holdId, machineId, taskIds })),
  );

/** `onEvent` gets every stored event; the store publishes them after the commit. */
export const createMutations = (sql: Sql, read: Reader, onEvent: (event: StoredEvent) => void): Mutations => {
  const refuseFullNotes = (projectId: Id | null): void => {
    const count = sql.value<number>('SELECT count(*) FROM notes WHERE project_id IS @projectId AND approved = 1 AND retired_at IS NULL', { projectId }) ?? 0;
    if (count >= MAX_NOTES) throw new OrcError('rule_broken', `There are already ${MAX_NOTES} notes. Replace or delete one first`);
  };

  const refuseFullProposals = (projectId: Id | null): void => {
    const count = sql.value<number>('SELECT count(*) FROM notes WHERE project_id IS @projectId AND approved = 0', { projectId }) ?? 0;
    if (count >= MAX_PROPOSALS) throw new OrcError('rule_broken', `There are already ${MAX_PROPOSALS} proposals waiting for the owner`);
  };

  const savePictures = (pictures: readonly PictureView[], owner: { projectId: Id; messageId?: Id; taskId?: Id }): void => {
    for (const { id, type, bytes, video } of pictures) picturesTable.insert(sql, { id, type, bytes, ...owner, ...(video && { videoId: video.id, moments: video.moments }) });
  };

  /** The goal that new work of the Manager is part of. */
  const goalOfProject = (projectId: Id): Id | null => sql.value<Id | null>('SELECT goal_id FROM projects WHERE id = @projectId', { projectId }) ?? null;

  /**
   * The goal a turn is part of, by what it was woken for. A question and its answer are part of the goal of the
   * turn that asked, so what a chat with another role sets off stays outside of every goal. News of a task is
   * part of the task's goal, and the Manager's other turns are part of the current one. Of several messages the
   * owner's count first, then those with a goal. Null: none.
   */
  const goalOfTurn = (turnId: Id, { projectId, taskId, role }: SessionRecord): Id | null => {
    if (taskId !== null) return sql.value<Id | null>('SELECT goal_id FROM tasks WHERE id = @taskId', { taskId }) ?? null;
    const otherwise = role === LEAD_ROLE ? goalOfProject(projectId) : null;
    const cause = sql.get<{ goalId: Id | null }>(
      `SELECT CASE WHEN q.id IS NOT NULL THEN asking.goal_id WHEN m.sender <> 'owner' AND m.task_id IS NOT NULL THEN t.goal_id ELSE @otherwise END AS goalId
       FROM messages m LEFT JOIN tasks t ON t.id = m.task_id
       LEFT JOIN questions q ON q.id = substr(m.idempotency_key, instr(m.idempotency_key, ':') + 1) AND m.idempotency_key IN (@asked || q.id, @answer || q.id)
       LEFT JOIN turns asking ON asking.id = q.turn_id
       WHERE m.delivered_turn = @turnId AND m.wakes = 1
       ORDER BY m.sender = 'owner' DESC, goalId IS NOT NULL DESC, m.rowid DESC LIMIT 1`,
      { turnId, otherwise, asked: askedKey(''), answer: answerKey('') },
    );
    return cause ? cause.goalId : otherwise;
  };

  /**
   * Before its first task, a goal takes the name of the last message the owner wrote to the Manager for it.
   * An earlier one may have been a question of its own, and would name all the work that follows. Returns the name.
   */
  const nameGoal = (projectId: Id, goalId: Id): Id => {
    if (sql.value('SELECT 1 FROM tasks WHERE project_id = @projectId AND goal_id = @goalId LIMIT 1', { projectId, goalId }) !== undefined) return goalId;
    const latest = sql.value<Id>(
      `SELECT m.id FROM messages m JOIN turns r ON r.id = m.delivered_turn
       WHERE m.project_id = @projectId AND m.sender = 'owner' AND m.recipient = 'lead' AND m.idempotency_key NOT LIKE @answers AND r.goal_id = @goalId
       ORDER BY m.rowid DESC LIMIT 1`,
      { projectId, goalId, answers: `${answerKey('')}%` },
    );
    if (latest === undefined || latest === goalId) return goalId;
    // By session, so that the index finds the turns and no prompt is read.
    sql.run('UPDATE turns SET goal_id = @latest WHERE session_id IN (SELECT id FROM sessions WHERE project_id = @projectId) AND goal_id = @goalId', { projectId, goalId, latest });
    sql.run('UPDATE projects SET goal_id = @latest WHERE id = @projectId AND goal_id = @goalId', { projectId, goalId, latest });
    return latest;
  };

  const saveDependencies = (taskId: Id, projectId: Id, dependsOn: Id[]): void => {
    const wanted = [...new Set(dependsOn)];
    const found = new Map(
      sql
        .all<{ id: Id; projectId: Id }>('SELECT id, project_id AS projectId FROM tasks WHERE id IN (SELECT value FROM json_each(@ids))', {
          ids: jsonList(wanted),
        })
        .map(row => [row.id, row.projectId]),
    );
    for (const id of wanted) {
      if (id === taskId) throw new OrcError('dependency_cycle', 'A task cannot depend on itself');
      const owner = found.get(id);
      if (owner === undefined) throw missing('task', id);
      if (owner !== projectId) throw new OrcError('rule_broken', `Task "${id}" belongs to another project`);
    }

    // Everything the new dependencies wait for themselves. Meeting this task again closes a circle.
    const cycle = sql.value(
      `WITH RECURSIVE up(id) AS (
         SELECT value FROM json_each(@ids)
         UNION SELECT d.depends_on FROM task_deps d JOIN up ON d.task_id = up.id)
       SELECT 1 FROM up WHERE id = @taskId`,
      { ids: jsonList(wanted), taskId },
    );
    if (cycle !== undefined) throw new OrcError('dependency_cycle', 'These tasks would wait for each other forever');

    sql.run('DELETE FROM task_deps WHERE task_id = @taskId', { taskId });
    for (const dependency of wanted) sql.run('INSERT INTO task_deps (task_id, depends_on) VALUES (@taskId, @dependency)', { taskId, dependency });
  };

  const insertRole = (projectId: Id, name: string, { title, access, instructions, reportsTo, contacts, active }: Omit<RoleInput, 'bindings'>): void => {
    // An update keeps the row, so roles stay in the order they were made.
    sql.run(
      `INSERT INTO roles (project_id, name, title, access, instructions, reports_to, contacts, active)
       VALUES (@projectId, @name, @title, @access, @instructions, coalesce(@reportsTo, 'lead'), coalesce(@contacts, '[]'), coalesce(@active, 1))
       ON CONFLICT (project_id, name) DO UPDATE SET title = excluded.title, access = excluded.access, instructions = excluded.instructions,
         reports_to = coalesce(@reportsTo, reports_to), contacts = coalesce(@contacts, contacts), active = coalesce(@active, active)`,
      { projectId, name, title, access, instructions, reportsTo: reportsTo ?? null, contacts: contacts === undefined ? null : JSON.stringify(contacts), active: active === undefined ? null : Number(active) },
    );
  };

  const usedByUnfinished = (projectId: Id, role: string, kinds: readonly TaskKind[]): boolean =>
    sql.value(
      `SELECT 1 FROM tasks WHERE project_id = @projectId AND role = @role AND state NOT IN ('merged','accepted','closed','cancelled')
         AND kind IN (SELECT value FROM json_each(@kinds)) LIMIT 1`,
      { projectId, role, kinds: jsonList(kinds) },
    ) !== undefined;

  /** For what an account or project only has while it is in use: a late answer must not bring it back after the removal. */
  const activeAccount = (id: Id): AccountRecord => {
    const account = need(read.account(id), 'account', id);
    if (account.removedAt !== null) throw missing('account', id);
    return account;
  };
  const activeProject = (id: Id): void => {
    if (need(read.project(id), 'project', id).archivedAt !== null) throw missing('project', id);
  };

  /** The loop limits count again from here. */
  const restartTurnCounts = (projectId: Id): void => {
    sql.run('UPDATE projects SET lead_turns = 0, lead_answers = 0 WHERE id = @projectId', { projectId });
    sql.run('UPDATE role_chats SET turns = 0 WHERE project_id = @projectId', { projectId });
  };

  /** Makes the row, so that what follows can change it. */
  const needRoleChat = (projectId: Id, role: string): void => {
    if (role === LEAD_ROLE) throw new OrcError('rule_broken', "The Manager's conversation is part of the project");
    need(read.role(projectId, role), 'role', role);
    sql.run('INSERT INTO role_chats (project_id, role) VALUES (@projectId, @role) ON CONFLICT DO NOTHING', { projectId, role });
  };

  /** For what a computer only has while it is linked: a late message must not bring it back. */
  const linkedMachine = (id: Id): MachineRecord => {
    const machine = need(read.machine(id), 'computer', id);
    if (machine.revokedAt !== null) throw new OrcError('rule_broken', `"${machine.name}" is no longer linked`);
    return machine;
  };
  const addForget: Mutations['addForget'] = ({ machineId, projectId, taskId, epoch, why, createdAt }) => {
    linkedMachine(machineId);
    sql.run(
      `INSERT INTO machine_forgets (machine_id, project_id, task_id, epoch, why, created_at) VALUES (@machineId, @projectId, @taskId, @epoch, @why, @createdAt)
       ON CONFLICT (machine_id, project_id, coalesce(task_id, '')) DO UPDATE SET epoch = excluded.epoch, why = excluded.why, created_at = excluded.created_at
         WHERE excluded.epoch >= epoch`,
      { machineId, projectId, taskId, epoch, why, createdAt },
    );
  };
  /** None of its helpers is left, so nobody may go on waiting for one. */
  const forgetPlaces = (projectId: Id): void => {
    sql.run("UPDATE projects SET runs_on = 'auto' WHERE id = @projectId AND runs_on = 'helpers'", { projectId });
    sql.run('UPDATE tasks SET runs_on = NULL WHERE project_id = @projectId AND runs_on <> @here', { projectId, here: THIS_COMPUTER });
  };
  const openJob = (machineId: Id, id: Id): RemoteJobRecord => {
    const job = need(read.remoteJob(machineId, id), 'job', id);
    if (job.endedAt !== null) throw new OrcError('conflict', 'This job has already ended');
    return job;
  };

  return {
    // Projects --------------------------------------------------------------
    createProject: project => {
      const { id: _, createdAt: _at, rootPath, ...given } = project;
      const earlier = read.projectByPath(rootPath);
      if (!earlier) {
        projectsTable.insert(sql, { ...project, maxTurnsPerHour: project.maxTurnsPerHour ?? DEFAULT_TURNS_PER_HOUR });
        const lead = need(TEAM_TEMPLATE.find(role => role.name === LEAD_ROLE) ?? null, 'role', LEAD_ROLE);
        insertRole(project.id, LEAD_ROLE, lead);
        return project.id;
      }
      if (earlier.archivedAt === null) throw new OrcError('conflict', 'This folder has already been added');
      projectsTable.update(sql, earlier.id, { ...given, approvalMode: 'ask', pushPolicy: 'ask', archivedAt: null });
      return earlier.id;
    },
    updateProject: (id, patch) => {
      if (!projectsTable.update(sql, id, patch)) throw missing('project', id);
    },
    archiveProject: (id, at) => {
      if (!projectsTable.update(sql, id, { archivedAt: at })) throw missing('project', id);
      const { mainEpoch } = need(read.project(id), 'project', id);
      for (const { machineId } of read.projectHelpers(id)) addForget({ machineId, projectId: id, taskId: null, epoch: mainEpoch, why: 'removed', createdAt: at });
      sql.run('DELETE FROM project_machines WHERE project_id = @id', { id });
      // With those computers gone, nothing of it could start when the folder is added again.
      forgetPlaces(id);
      // The index is made from the repository, so it can be made again. Notes can't, and wait with the tasks.
      sql.run('DELETE FROM brain_files WHERE project_id = @id', { id });
      sql.run('DELETE FROM brain_status WHERE project_id = @id', { id });
      // Like the approval mode: a permission must not come back with the folder.
      sql.run('DELETE FROM command_rules WHERE project_id = @id', { id });
      sql.run('DELETE FROM pushes WHERE project_id = @id', { id });
      sql.run('UPDATE approvals SET push_wish = NULL WHERE project_id = @id AND push_wish IS NOT NULL', { id });
      sql.run("UPDATE approvals SET status = 'expired', decided_at = @at WHERE project_id = @id AND kind = 'push' AND status = 'pending'", { id, at });
      sql.run('UPDATE tasks SET may_push = 0 WHERE project_id = @id AND may_push = 1', { id });
    },
    setProjectMain: (id, { state, machineId, epoch }) => {
      const project = need(read.project(id), 'project', id);
      if (epoch < project.mainEpoch) throw new OrcError('rule_broken', 'Another computer has decided about this project since then');
      projectsTable.update(sql, id, { mainState: state, mainMachineId: machineId, mainEpoch: epoch });
    },
    releaseHelpers: (projectId, epoch, at) => {
      for (const { machineId } of read.projectHelpers(projectId)) addForget({ machineId, projectId, taskId: null, epoch, why: 'moved', createdAt: at });
      sql.run('DELETE FROM project_machines WHERE project_id = @projectId', { projectId });
      forgetPlaces(projectId);
    },
    setProjectHelpers: (projectId, helpers, at) => {
      activeProject(projectId);
      const { mainState, mainEpoch } = need(read.project(projectId), 'project', projectId);
      if (mainState !== 'here') throw new OrcError('rule_broken', 'Only the computer that decides about a project can share it');
      const wanted = new Set(helpers.map(({ machineId }) => linkedMachine(machineId).id));
      for (const { machineId } of read.projectHelpers(projectId)) {
        if (wanted.has(machineId)) continue;
        sql.run('DELETE FROM project_machines WHERE project_id = @projectId AND machine_id = @machineId', { projectId, machineId });
        sql.run('UPDATE tasks SET runs_on = NULL WHERE project_id = @projectId AND runs_on = @machineId', { projectId, machineId });
        addForget({ machineId, projectId, taskId: null, epoch: mainEpoch, why: 'unshared', createdAt: at });
      }
      for (const { machineId, sendIgnoredFiles } of helpers) {
        sql.run(
          `INSERT INTO project_machines (project_id, machine_id, send_ignored, created_at) VALUES (@projectId, @machineId, @sends, @at)
           ON CONFLICT (project_id, machine_id) DO UPDATE SET send_ignored = excluded.send_ignored`,
          { projectId, machineId, sends: sendIgnoredFiles ? 1 : 0, at },
        );
        // Shared again before it was gone there: then it stays.
        sql.run('DELETE FROM machine_forgets WHERE machine_id = @machineId AND project_id = @projectId AND task_id IS NULL', { projectId, machineId });
      }
    },
    setLeadWait: (projectId, reasons) => {
      const wait = waitJson(reasons);
      if (sql.run('UPDATE projects SET lead_wait = @wait WHERE id = @projectId AND lead_wait <> @wait', { projectId, wait }) > 0) return true;
      need(read.project(projectId), 'project', projectId);
      return false;
    },
    updateRoleChat: (projectId, role, patch) => {
      needRoleChat(projectId, role);
      const { pausedReason, notBefore } = { ...read.roleChat(projectId, role), ...patch };
      sql.run(
        `UPDATE role_chats SET paused_reason = @pausedReason, not_before = @notBefore, turns = CASE WHEN @resumed THEN 0 ELSE turns END
         WHERE project_id = @projectId AND role = @role`,
        { projectId, role, pausedReason, notBefore, resumed: patch.pausedReason === null ? 1 : 0 },
      );
    },
    setRoleWait: (projectId, role, reasons) => {
      needRoleChat(projectId, role);
      const wait = waitJson(reasons);
      return sql.run('UPDATE role_chats SET wait = @wait WHERE project_id = @projectId AND role = @role AND wait <> @wait', { projectId, role, wait }) > 0;
    },

    // Accounts --------------------------------------------------------------
    createAccount: account => {
      accountsTable.insert(sql, { ...account, maxParallel: account.maxParallel ?? DEFAULT_MAX_PARALLEL });
    },
    updateAccount: (id, patch) => {
      if (!accountsTable.update(sql, id, patch)) throw missing('account', id);
    },
    removeAccount: (id, at) => {
      const account = need(read.account(id), 'account', id);
      if (account.removedAt !== null) return;
      if (readRunningTurns(sql).has(id) || readWorkers(sql).has(id)) throw new OrcError('busy', 'An agent is working on this account');
      sql.run('DELETE FROM role_bindings WHERE account_id = @id', { id });
      sql.run('DELETE FROM quota_readings WHERE account_id = @id', { id });
      sql.run('DELETE FROM start_failures WHERE account_id = @id', { id });
      accountsTable.update(sql, id, { removedAt: at, status: 'signed_out' });
    },
    saveQuota: (accountId, readings) => {
      need(read.account(accountId), 'account', accountId);
      const known = new Map(read.quotaReadings(accountId).map(reading => [reading.label, reading]));
      for (const reading of readings) {
        const earlier = known.get(reading.label);
        if (reading.usedPct === null && earlier && earlier.usedPct !== null && readingApplies(earlier, reading.observedAt)) continue;
        const { label, minutes, usedPct, resetsAt, model, source, observedAt } = reading;
        sql.run(
          `INSERT INTO quota_readings (account_id, label, minutes, used_pct, resets_at, model, source, observed_at)
           VALUES (@accountId, @label, @minutes, @usedPct, @resetsAt, @model, @source, @observedAt)
           ON CONFLICT (account_id, label) DO UPDATE SET minutes = excluded.minutes, used_pct = excluded.used_pct,
             resets_at = excluded.resets_at, model = excluded.model, source = excluded.source, observed_at = excluded.observed_at`,
          { accountId, label, minutes, usedPct, resetsAt, model, source, observedAt },
        );
        known.set(label, reading);
      }
    },

    countStartFailure: (accountId, model, { signature, reason, at }) => {
      activeAccount(accountId);
      const earlier = sql.get<{ signature: string; count: number; blocked: 0 | 1 }>(
        'SELECT signature, count, blocked FROM start_failures WHERE account_id = @accountId AND model IS @model',
        { accountId, model },
      );
      // Only the owner, or a turn that starts after all, lifts a block. Another failure doesn't.
      if (earlier?.blocked) return false;
      const count = earlier?.signature === signature ? earlier.count + 1 : 1;
      const blocks = count >= MAX_START_FAILURES;
      sql.run(
        `INSERT INTO start_failures (account_id, model, signature, count, reason, blocked, failed_at)
         VALUES (@accountId, @model, @signature, @count, @reason, @blocked, @at)
         ON CONFLICT (account_id, coalesce(model, '')) DO UPDATE SET signature = excluded.signature, count = excluded.count,
           reason = excluded.reason, blocked = excluded.blocked, failed_at = excluded.failed_at`,
        { accountId, model, signature, count, reason, blocked: blocks ? 1 : 0, at },
      );
      return blocks;
    },
    clearStartFailures: (accountId, model) => {
      need(read.account(accountId), 'account', accountId);
      sql.run(`DELETE FROM start_failures WHERE account_id = @accountId ${model === undefined ? '' : 'AND model IS @model'}`, { accountId, model });
    },

    // Roles -----------------------------------------------------------------
    saveRole: (projectId, name, { bindings, ...role }) => {
      need(read.project(projectId), 'project', projectId);
      if (name === LEAD_ROLE && role.access !== 'read') throw new OrcError('rule_broken', 'The Manager can only read and delegate');
      if (name === LEAD_ROLE && role.active === false) throw new OrcError('rule_broken', 'The Manager cannot be switched off. Work with one agent directly instead');
      // The same rule as in createTask: work that can't be written can't be merged.
      if (role.access === 'read' && usedByUnfinished(projectId, name, ['change'])) {
        throw new OrcError('conflict', 'Unfinished tasks use this role, so it has to stay able to write');
      }

      const accounts = bindings.map(({ accountId }) => activeAccount(accountId));
      if (new Set(bindings.map(b => b.accountId)).size < bindings.length || new Set(bindings.map(b => b.rank)).size < bindings.length) {
        throw new OrcError('invalid', 'An account can serve a role once, and each needs its own rank');
      }
      const clash = bindingClash(accounts);
      if (clash) {
        const kind = clash[0].auth === 'subscription' ? 'subscription' : 'API key';
        throw new OrcError('rule_broken', `"${clash[0].alias}" and "${clash[1].alias}" are both a ${clash[0].provider} ${kind}. A role can use one of each`);
      }

      insertRole(projectId, name, role);
      sql.run('DELETE FROM role_bindings WHERE project_id = @projectId AND role = @name', { projectId, name });
      bindings.forEach(({ accountId, rank, model, effort = null }, index) => {
        const { provider, auth } = accounts[index] as AccountRecord;
        sql.run(
          `INSERT INTO role_bindings (project_id, role, provider, auth, account_id, rank, model, effort)
           VALUES (@projectId, @name, @provider, @auth, @accountId, @rank, @model, @effort)`,
          { projectId, name, provider, auth, accountId, rank, model, effort },
        );
      });
    },
    deleteRole: (projectId, name) => {
      if (name === LEAD_ROLE) throw new OrcError('rule_broken', 'The Manager cannot be deleted');
      if (usedByUnfinished(projectId, name, taskKindSchema.options)) throw new OrcError('conflict', 'Unfinished tasks use this role');
      if (sql.run('DELETE FROM roles WHERE project_id = @projectId AND name = @name', { projectId, name }) === 0) throw missing('role', name);
      // Another role may get this name one day. It must neither read a message for this one, nor go on from its
      // conversation, nor be asked by those who could ask this one.
      sql.run(
        `UPDATE roles SET contacts = (SELECT json_group_array(value) FROM json_each(roles.contacts) WHERE value <> @name)
         WHERE project_id = @projectId AND EXISTS (SELECT 1 FROM json_each(roles.contacts) WHERE value = @name)`,
        { projectId, name },
      );
      sql.run('DELETE FROM messages WHERE project_id = @projectId AND recipient = @address AND delivered_turn IS NULL', {
        projectId,
        address: roleAddress(name),
      });
      sql.run('UPDATE sessions SET handoff = NULL WHERE project_id = @projectId AND role = @name AND task_id IS NULL', { projectId, name });
    },

    // Tasks -----------------------------------------------------------------
    createTask: ({ dependsOn = [], createdBy = 'owner', pictures = [], ...task }) => {
      need(read.project(task.projectId), 'project', task.projectId);
      const role = need(read.role(task.projectId, task.role), 'role', task.role);
      if (role.name === DIRECT_ROLE) throw new OrcError('rule_broken', 'The agent that works without the team takes no tasks');
      if (!role.active) throw new OrcError('rule_broken', `The owner has switched off the role "${role.name}", so it takes no tasks`);
      if (role.access !== 'write' && task.kind !== 'report') {
        throw new OrcError('rule_broken', `The role "${role.name}" can't write, so its work could never be merged. It can only take a task that ends in a report`);
      }
      // The Manager has heard that its goal is over. A task the owner makes now is none of it, so its end is no news.
      if (createdBy === 'owner' && read.isGoalOver(task.projectId)) sql.run('UPDATE projects SET goal_tasks = 0 WHERE id = @id', { id: task.projectId });
      tasksTable.insert(sql, { ...task, stateSince: task.createdAt, updatedAt: task.createdAt });
      savePictures(pictures, { projectId: task.projectId, taskId: task.id });
      saveDependencies(task.id, task.projectId, dependsOn);
      if (createdBy === 'lead') {
        sql.run('UPDATE projects SET goal_tasks = goal_tasks + 1 WHERE id = @id', { id: task.projectId });
        // That of the turn that creates it: the owner may have begun another goal while it runs.
        const running = sql.value<Id | null>(
          `SELECT r.goal_id FROM sessions s JOIN turns r ON r.session_id = s.id AND r.state = 'running'
           WHERE s.project_id = @projectId AND s.task_id IS NULL AND s.role = @role`,
          { projectId: task.projectId, role: LEAD_ROLE },
        );
        const goalId = running === undefined ? goalOfProject(task.projectId) : running;
        if (goalId !== null) sql.run('UPDATE tasks SET goal_id = @goalId WHERE id = @id', { id: task.id, goalId: nameGoal(task.projectId, goalId) });
      }
    },
    updateTask: (id, patch, at) => {
      if (!tasksTable.update(sql, id, patch, { updatedAt: at })) throw missing('task', id);
    },
    setTaskDependencies: (id, dependsOn, at) => {
      const task = need(read.task(id), 'task', id);
      if (task.state !== 'ready') throw new OrcError('conflict', 'Dependencies can only change while the task is ready');
      saveDependencies(id, task.projectId, dependsOn);
      tasksTable.update(sql, id, { updatedAt: at });
    },
    applyTransition: (id, from, next, at) => {
      const task = need(read.task(id), 'task', id);
      if (task.state !== from) throw new OrcError('conflict', `The task is ${task.state}, no longer ${from}`);
      const { state, correctivePasses, conflicts, errorCount, nudges, interruptions, mergeRecorded } = next;
      // Wait reasons belong to the state that is left behind.
      tasksTable.update(sql, id, {
        state, correctivePasses, conflicts, errorCount, nudges, interruptions, mergeRecorded, wait: [], waitUntil: null, updatedAt: at,
        // Some steps leave it where it is, such as those of a merge.
        ...(state !== from && { setbacks: {}, stateSince: at }),
      });
      if (state !== from) restartTurnCounts(task.projectId);
    },
    addTaskMaker: (id, machineId, at) => {
      if (!tasksTable.update(sql, id, { fromHelper: true, updatedAt: at })) throw missing('task', id);
      sql.run('INSERT INTO task_makers (task_id, machine_id) VALUES (@id, @machineId) ON CONFLICT DO NOTHING', { id, machineId });
    },
    setTaskWait: (id, reasons, until) => {
      const task = need(read.task(id), 'task', id);
      if (reasons.length > 0 && !WAITING_STATES.has(task.state)) throw new OrcError('conflict', `A task that is ${task.state} doesn't wait`);
      const changed = sql.run(
        'UPDATE tasks SET wait = @wait, wait_until = @until WHERE id = @id AND (wait <> @wait OR wait_until IS NOT @until)',
        { id, wait: waitJson(reasons), until },
      );
      return changed > 0;
    },

    // Sessions and turns ----------------------------------------------------
    createSession: session => sessionsTable.insert(sql, session),
    updateSession: (id, patch) => {
      if (!sessionsTable.update(sql, id, patch)) throw missing('session', id);
    },
    clearSessionTokens: () => {
      sql.run('UPDATE sessions SET token_hash = NULL WHERE token_hash IS NOT NULL');
    },
    startTurn: ({ id, sessionId, prompt, setup, startedAt, messageIds, machineId }) => {
      const session = need(read.session(sessionId), 'session', sessionId);
      if (session.endedAt !== null) throw new OrcError('conflict', 'This session has ended');
      // The unique index covers one session. An earlier one may have been ended while its agent is
      // still being stopped, and two agents would then write in the same worktree.
      const other = sql.value(
        `SELECT 1 FROM sessions s JOIN turns r ON r.session_id = s.id AND r.state = 'running'
         WHERE s.project_id = @projectId AND s.task_id IS @taskId AND s.role = @role AND s.id <> @sessionId LIMIT 1`,
        { projectId: session.projectId, taskId: session.taskId, role: session.role, sessionId },
      );
      if (other !== undefined) throw new OrcError('conflict', 'A turn of an earlier session for the same work is still running');
      turnsTable.insert(sql, { id, sessionId, prompt, ...(setup && { setup }), ...(machineId && { machineId }), startedAt, state: 'running' });
      for (const messageId of new Set(messageIds)) {
        const marked = sql.run(
          'UPDATE messages SET delivered_turn = @id, attempts = attempts + 1 WHERE id = @messageId AND delivered_turn IS NULL',
          { id, messageId },
        );
        if (marked > 0) continue;
        need(read.message(messageId), 'message', messageId);
        throw new OrcError('conflict', `Message "${messageId}" was already given to another turn`);
      }
      const { projectId, role } = session;
      const kind = agentRoleOf(session);
      const isReview =
        kind === 'lead' &&
        sql.value<number>('SELECT min(idempotency_key LIKE @pattern) FROM messages WHERE delivered_turn = @id AND wakes = 1', { id, pattern: `${REVIEW_KEY}%` }) === 1;
      sql.run('UPDATE turns SET goal_id = @goalId, review = @review WHERE id = @id', { id, goalId: goalOfTurn(id, session), review: isReview ? 1 : 0 });
      if (kind === 'lead') {
        const [answers = 0, others = 0] = [true, false].map(isAnswer =>
          sql.value<number>(
            "SELECT count(*) FROM messages WHERE delivered_turn = @id AND wakes = 1 AND ((idempotency_key LIKE 'answer:%' AND sender <> 'owner') OR idempotency_key LIKE @request) = @isAnswer",
            { id, request: `${REQUEST_KEY}%`, isAnswer: isAnswer ? 1 : 0 },
          ),
        );
        const counter = answers > 0 && others === 0 ? 'lead_answers' : 'lead_turns';
        sql.run(`UPDATE projects SET ${counter} = ${counter} + 1 WHERE id = @projectId`, { projectId });
      }
      if (kind === 'adviser' || kind === 'direct') {
        needRoleChat(projectId, role);
        sql.run('UPDATE role_chats SET turns = turns + 1 WHERE project_id = @projectId AND role = @role', { projectId, role });
      }
    },
    reportSetup: (turnId, reported) => {
      const { setup } = need(read.turn(turnId), 'turn', turnId);
      const next = { ...(setup ?? { model: null, effort: null }), reported };
      if (isDeepStrictEqual(next, setup)) return false;
      turnsTable.update(sql, turnId, { setup: next });
      return true;
    },
    turnAnswered: (id, at) => {
      sql.run('UPDATE turns SET first_output_at = @at WHERE id = @id AND first_output_at IS NULL', { id, at });
    },
    countToolUse: (id, tool, chars) => {
      const { toolUse } = need(read.turn(id), 'turn', id);
      const { calls, chars: before } = toolUse[tool] ?? { calls: 0, chars: 0 };
      turnsTable.update(sql, id, { toolUse: { ...toolUse, [tool]: { calls: calls + 1, chars: before + chars } } });
    },
    endTurn: (id, { outcome, errorKind, reason, costUsd, usage, at }) => {
      const turn = need(read.turn(id), 'turn', id);
      // A second end, such as from recovery, must not rewrite what the first one recorded.
      if (turn.state !== 'running') throw new OrcError('conflict', 'This turn has already ended');
      turnsTable.update(sql, id, { ...usage, state: outcome, errorKind, reason, costUsd, endedAt: at });
      if (outcome === 'ok') return [];
      const returned = sql.all<{ id: Id }>('SELECT id FROM messages WHERE delivered_turn = @id ORDER BY rowid', { id });
      sql.run('UPDATE messages SET delivered_turn = NULL, passed = NULL WHERE delivered_turn = @id', { id });
      return returned.map(message => message.id);
    },

    // Messages, questions and holds -----------------------------------------
    createMessage: ({ source, pictures = [], ...message }) => {
      const earlier = read.messageByKey(message.idempotencyKey);
      if (earlier) return { message: earlier, created: false };
      messagesTable.insert(sql, { ...message, sourceTurn: source?.turnId ?? null, sourceBlock: source?.block ?? null });
      savePictures(pictures, { projectId: message.projectId, messageId: message.id });
      if (message.sender === 'owner') restartTurnCounts(message.projectId);
      if (message.sender === 'owner' && message.recipient === 'lead' && !isAnswerKey(message.idempotencyKey)) {
        // While its tasks go on, a message such as "How far are you?" is about the same goal.
        sql.run(`UPDATE projects AS p SET goal_tasks = 0 WHERE id = @projectId AND NOT EXISTS (${OPEN_TASKS_OF_LEAD})`, { projectId: message.projectId });
        // For the token totals. A goal without a task goes on: the Manager may have asked back before it planned.
        // Only its own open tasks hold it: one of the owner is part of no goal, and could stay open for days.
        sql.run(
          `UPDATE projects AS p SET goal_id = @id WHERE id = @projectId AND NOT EXISTS (${OPEN_TASKS_OF_LEAD} AND t.goal_id = p.goal_id)
             AND (p.goal_id IS NULL OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.goal_id = p.goal_id))`,
          { projectId: message.projectId, id: message.id },
        );
      }
      return { message: need(read.message(message.id), 'message', message.id), created: true };
    },
    editMessage: (id, { body, keepPictures, pictures }) => {
      const message = need(read.message(id), 'message', id);
      if (!isEditable(message)) throw new OrcError('expired', 'An agent has already read this message');
      messagesTable.update(sql, id, { body });
      sql.run('DELETE FROM pictures WHERE message_id = @id AND id NOT IN (SELECT value FROM json_each(@kept))', { id, kept: jsonList(keepPictures) });
      savePictures(pictures, { projectId: message.projectId, messageId: id });
      return need(read.message(id), 'message', id);
    },
    passMessage: (id, turnId) => {
      if (need(read.turn(turnId), 'turn', turnId).state !== 'running') throw new OrcError('conflict', 'This turn has ended');
      const marked = sql.run("UPDATE messages SET delivered_turn = @turnId, passed = 'sent', attempts = attempts + 1 WHERE id = @id AND delivered_turn IS NULL", { id, turnId });
      if (marked === 0) throw new OrcError('conflict', `Message "${id}" was already given to another turn`);
    },
    messagePassed: (id, turnId, became) =>
      sql.run(
        became === 'read'
          ? "UPDATE messages SET passed = 'read' WHERE id = @id AND delivered_turn = @turnId"
          : 'UPDATE messages SET passed = NULL, delivered_turn = NULL, attempts = attempts - 1 WHERE id = @id AND delivered_turn = @turnId',
        { id, turnId },
      ) > 0,
    saveToolOutput: ({ turnId, callId, text, isCut, at }) => {
      sql.run('INSERT OR REPLACE INTO tool_outputs (turn_id, call_id, text, is_cut, created_at) VALUES (@turnId, @callId, @text, @isCut, @at)', { turnId, callId, text, isCut: isCut ? 1 : 0, at });
    },
    pruneToolOutputs: before => {
      sql.run('DELETE FROM tool_outputs WHERE created_at < @before', { before });
    },
    withdrawMessage: key => {
      sql.run('DELETE FROM messages WHERE idempotency_key = @key AND delivered_turn IS NULL', { key });
    },
    finishGoals: () =>
      sql
        .all<{ id: Id }>(
          `UPDATE projects AS p SET done_goal_id = goal_id
           WHERE p.archived_at IS NULL AND p.main_state = 'here' AND p.goal_id IS NOT NULL AND p.done_goal_id IS NOT p.goal_id
             AND EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.goal_id = p.goal_id AND t.state IN ('merged','accepted','closed'))
             AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.goal_id = p.goal_id AND t.state NOT IN ('merged','accepted','closed','cancelled'))
             -- The Manager may still plan more, or ask something.
             AND NOT EXISTS (SELECT 1 FROM sessions s JOIN turns r ON r.session_id = s.id AND r.state = 'running'
               WHERE s.project_id = p.id AND s.task_id IS NULL AND s.role = @lead)
             AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.project_id = p.id AND m.recipient = @lead AND m.wakes = 1 AND m.delivered_turn IS NULL)
             AND NOT EXISTS (SELECT 1 FROM questions q JOIN turns r ON r.id = q.turn_id
               WHERE q.project_id = p.id AND q.answered_at IS NULL AND r.goal_id = p.goal_id)
           RETURNING id`,
          { lead: LEAD_ROLE },
        )
        .map(row => row.id),
    picturesGiven: (ids, sessionId) => {
      sql.run('UPDATE pictures SET given_session = @sessionId WHERE id IN (SELECT value FROM json_each(@ids))', { sessionId, ids: jsonList(ids) });
    },
    picturesFailed: ids => {
      sql.run('UPDATE pictures SET failures = failures + 1 WHERE id IN (SELECT value FROM json_each(@ids))', { ids: jsonList(ids) });
    },
    saveVideo: video => videosTable.insert(sql, video),
    describeVideo: (id, facts) => {
      if (need(read.video(id), 'video', id).facts === null) videosTable.update(sql, id, { facts });
    },
    dropVideos: before => {
      sql.run('DELETE FROM videos WHERE created_at < @before AND NOT EXISTS (SELECT 1 FROM pictures p WHERE p.video_id = videos.id)', { before });
    },
    discardVideo: id => {
      sql.run('DELETE FROM videos WHERE id = @id AND NOT EXISTS (SELECT 1 FROM pictures p WHERE p.video_id = videos.id)', { id });
    },
    saveSeenPicture: picture => seenPicturesTable.insert(sql, picture),
    dropSeenPictures: ({ before, maxBytes }) => {
      sql.run('DELETE FROM seen_pictures WHERE created_at < @before', { before });
      sql.run(
        `DELETE FROM seen_pictures WHERE id IN (
          SELECT id FROM (SELECT id, sum(bytes) OVER (ORDER BY created_at DESC, rowid DESC) AS total FROM seen_pictures) WHERE total > @maxBytes)`,
        { maxBytes },
      );
    },
    passQuestionToOwner: id => {
      if (!questionsTable.update(sql, id, { audience: 'owner', askedRole: null })) throw missing('question', id);
      sql.run("UPDATE holds SET kind = 'owner_question' WHERE question_id = @id AND kind = 'lead_question'", { id });
    },
    createQuestion: question => questionsTable.insert(sql, { askedRole: null, context: null, multiple: false, ...question }),
    answerQuestion: (id, answer, at) => {
      const question = need(read.question(id), 'question', id);
      if (question.answeredAt !== null) throw new OrcError('conflict', 'This question already has an answer');
      questionsTable.update(sql, id, { answer, answeredAt: at });
    },
    createHold: hold => holdsTable.insert(sql, hold),
    releaseHold: (id, at) => {
      if (need(read.hold(id), 'hold', id).releasedAt !== null) return false;
      return holdsTable.update(sql, id, { releasedAt: at });
    },

    // Approvals and gates ---------------------------------------------------
    createApproval: approval => approvalsTable.insert(sql, approval),
    resolveApproval: (id, status, at, { lead, unanswered } = {}) => {
      if (need(read.approval(id), 'approval', id).status !== 'pending') return false;
      return approvalsTable.update(sql, id, { status, decidedAt: at, ...(lead && { lead }), ...(unanswered && { unanswered }) });
    },
    leaveApproval: (id, lead, ownerUntil) => {
      if (sql.run("UPDATE approvals SET lead = @lead, owner_until = @ownerUntil WHERE id = @id AND status = 'pending' AND lead IS NOT NULL", { id, ownerUntil, lead: JSON.stringify(lead) }) === 0) throw missing('approval', id);
    },
    setPushWish: (approvalId, choice) => {
      if (sql.run('UPDATE approvals SET push_wish = @wish WHERE id = @approvalId', { approvalId, wish: choice && JSON.stringify(choice) }) === 0) throw missing('approval', approvalId);
    },
    savePush: (projectId, patch) => {
      const push = { ...read.push(projectId), ...patch };
      sql.run('DELETE FROM pushes WHERE project_id = @projectId', { projectId });
      pushesTable.insert(sql, push);
    },
    addCommandRule: ({ id, projectId, shell, folder, command, createdAt }) => {
      activeProject(projectId);
      sql.run(
        `INSERT INTO command_rules (id, project_id, shell, folder, command, created_at)
         VALUES (@id, @projectId, @shell, @folder, @command, @createdAt)
         ON CONFLICT (project_id, shell, folder, command) DO NOTHING`,
        { id, projectId, shell, folder, command, createdAt },
      );
    },
    deleteCommandRule: id => {
      if (sql.run('DELETE FROM command_rules WHERE id = @id', { id }) === 0) throw missing('command rule', id);
    },
    startGateRun: run => gateRunsTable.insert(sql, run),
    finishGateRun: (id, { status, exitCode, at }) => {
      const run = need(read.gateRun(id), 'gate run', id);
      if (run.status !== 'running') throw new OrcError('conflict', 'This gate run has already ended');
      gateRunsTable.update(sql, id, { status, exitCode, endedAt: at });
    },

    // Memory and brain ------------------------------------------------------
    createNote: note => {
      if (note.projectId !== null) activeProject(note.projectId);
      if (note.approved) refuseFullNotes(note.projectId);
      else refuseFullProposals(note.projectId);
      notesTable.insert(sql, note);
    },
    updateNote: (id, { text, author, files, pinned, approved }, at) => {
      const note = need(read.note(id), 'note', id);
      if ((approved && !note.approved) || note.retiredAt !== null) refuseFullNotes(note.projectId);
      const isOutdated = text !== undefined || note.retiredAt !== null ? false : undefined;
      if (!notesTable.update(sql, id, { text, author, files, pinned, approved, isOutdated, updatedAt: at, usedAt: at, retiredAt: null })) throw missing('note', id);
    },
    markNotes: (ids, mark) => {
      for (const id of ids) if (!notesTable.update(sql, id, mark)) throw missing('note', id);
    },
    deleteNote: id => {
      if (sql.run('DELETE FROM notes WHERE id = @id', { id }) === 0) throw missing('note', id);
    },
    saveBrainStatus: (projectId, status) => {
      activeProject(projectId);
      sql.run(
        `INSERT INTO brain_status (project_id, status) VALUES (@projectId, @status)
         ON CONFLICT (project_id) DO UPDATE SET status = excluded.status`,
        { projectId, status: JSON.stringify(status) },
      );
    },
    // 5,000 files take about a second and nothing else runs meanwhile. A caller with many should pass
    // about 100 at a time, each in a transaction of its own, and let the event loop turn in between.
    saveBrainFiles: (projectId, { changed, removed }) => {
      activeProject(projectId);
      for (const path of removed) sql.run('DELETE FROM brain_files WHERE project_id = @projectId AND path = @path', { projectId, path });
      for (const { path, entry, words } of changed) {
        const id = sql.value<number>(
          `INSERT INTO brain_files (project_id, path, entry) VALUES (@projectId, @path, @entry)
           ON CONFLICT (project_id, path) DO UPDATE SET entry = excluded.entry RETURNING id`,
          { projectId, path, entry: JSON.stringify(entry ?? null) },
        );
        sql.run(
          'INSERT OR REPLACE INTO brain_fts (rowid, project_id, path, symbols, headings) VALUES (@id, @projectId, @words, @symbols, @headings)',
          { id, projectId, words: words.path, symbols: words.symbols, headings: words.headings },
        );
      }
    },

    // Machine ---------------------------------------------------------------
    saveProcess: ({ ref, owner }) => {
      sql.run(
        `INSERT OR REPLACE INTO processes (pid, started_at, marker, kind, account_id, turn_id, gate_run_id)
         VALUES (@pid, @startedAt, @marker, @kind, @accountId, @turnId, @gateRunId)`,
        {
          ...ref,
          kind: owner.kind,
          accountId: owner.accountId ?? null,
          turnId: owner.turnId ?? null,
          gateRunId: owner.gateRunId ?? null,
        },
      );
    },
    // Without an error for an unknown one: its end can be noticed twice, at exit and at startup.
    deleteProcess: ({ pid, startedAt }) => {
      sql.run('DELETE FROM processes WHERE pid = @pid AND started_at = @startedAt', { pid, startedAt });
    },
    saveSettings: patch => writeSettings(sql, patch),
    saveToolCall: (sessionId, key, result) => {
      sql.run('INSERT INTO tool_calls (session_id, key, result) VALUES (@sessionId, @key, @result) ON CONFLICT (session_id, key) DO NOTHING', {
        sessionId,
        key,
        result: JSON.stringify(result ?? null),
      });
    },
    createDevice: device => devicesTable.insert(sql, { ...device, lastSeenAt: device.createdAt }),
    touchDevice: (id, at) => {
      if (!devicesTable.update(sql, id, { lastSeenAt: at })) throw missing('device', id);
    },
    revokeDevice: (id, at) => {
      if (need(read.device(id), 'device', id).revokedAt !== null) return false;
      return devicesTable.update(sql, id, { revokedAt: at });
    },

    // Other computers -------------------------------------------------------
    pairMachine: machine => {
      const earlier = read.machine(machine.id);
      if (!earlier) return machinesTable.insert(sql, machineRowOf({ ...machine, lending: DEFAULT_LENDING }));
      if (earlier.revokedAt === null) throw new OrcError('conflict', 'This computer is already linked');
      // The id is made from the key, so another key under it can only be a mistake.
      if (earlier.pin !== machine.pin) throw new OrcError('conflict', 'Another computer already has this id');
      // Whoever has the copy would be let in again together with it.
      if (earlier.revokedWhy === 'key_copied') throw new OrcError('rule_broken', 'Somebody may have copied the key of this computer. Make a new one on it first');
      machinesTable.update(sql, machine.id, machineRowOf({ ...machine, lending: DEFAULT_LENDING, offer: null, lastSeenAt: null, revokedAt: null, revokedWhy: null }));
    },
    updateMachine: (id, patch) => {
      linkedMachine(id);
      machinesTable.update(sql, id, machineRowOf(patch));
    },
    revokeMachine: (id, why, at) => {
      if (need(read.machine(id), 'computer', id).revokedAt !== null) return false;
      machinesTable.update(sql, id, machineRowOf({ lending: DEFAULT_LENDING, offer: null, revokedAt: at, revokedWhy: why }));
      sql.run(
        `UPDATE remote_jobs SET state = iif(direction = 'out', 'lost', 'cancelled'), lease_until = NULL, ended_at = @at WHERE machine_id = @id AND ended_at IS NULL`,
        { id, at },
      );
      sql.run('UPDATE tasks SET runs_on = NULL WHERE runs_on = @id', { id });
      // Its copies and conversations here stay listed until they are deleted from the disk.
      for (const table of ['project_machines', 'machine_accounts', 'machine_forgets']) sql.run(`DELETE FROM ${table} WHERE machine_id = @id`, { id });
      return true;
    },
    saveMachineAccounts: (machineId, accounts) => {
      linkedMachine(machineId);
      sql.run('DELETE FROM machine_accounts WHERE machine_id = @machineId', { machineId });
      for (const account of accounts) machineAccountsTable.insert(sql, { ...account, machineId });
    },
    addForget,
    confirmForget: ({ machineId, projectId, taskId, epoch }) => {
      sql.run('DELETE FROM machine_forgets WHERE machine_id = @machineId AND project_id = @projectId AND task_id IS @taskId AND epoch <= @epoch', {
        machineId,
        projectId,
        taskId,
        epoch,
      });
    },

    createRemoteJob: job => {
      linkedMachine(job.machineId);
      remoteJobsTable.insert(sql, job);
    },
    updateRemoteJob: (machineId, id, patch) => {
      const job = openJob(machineId, id);
      if ((patch.lastSeq ?? job.lastSeq) < job.lastSeq || (patch.sentSeq ?? job.sentSeq) < job.sentSeq) {
        throw new OrcError('conflict', 'This job is already further');
      }
      const { state, turnId, lastSeq, sentSeq, leaseUntil } = { ...job, ...patch };
      sql.run(
        `UPDATE remote_jobs SET state = @state, turn_id = @turnId, last_seq = @lastSeq, sent_seq = @sentSeq, lease_until = @leaseUntil
         WHERE machine_id = @machineId AND id = @id`,
        { machineId, id, state, turnId, lastSeq, sentSeq, leaseUntil },
      );
    },
    endRemoteJob: (machineId, id, state, at) => {
      need(read.remoteJob(machineId, id), 'job', id);
      return (
        sql.run('UPDATE remote_jobs SET state = @state, lease_until = NULL, ended_at = @at WHERE machine_id = @machineId AND id = @id AND ended_at IS NULL', {
          machineId,
          id,
          state,
          at,
        }) > 0
      );
    },

    saveProjectCopy: ({ machineId, projectId, name, mainEpoch, roles, lastUsedAt }) => {
      linkedMachine(machineId);
      sql.run(
        `INSERT INTO project_copies (machine_id, project_id, name, main_epoch, roles, last_used_at) VALUES (@machineId, @projectId, @name, @mainEpoch, @roles, @lastUsedAt)
         ON CONFLICT (machine_id, project_id) DO UPDATE SET name = excluded.name, main_epoch = excluded.main_epoch, roles = excluded.roles, last_used_at = excluded.last_used_at`,
        { machineId, projectId, name, mainEpoch, roles: JSON.stringify(roles), lastUsedAt },
      );
    },
    deleteProjectCopy: (machineId, projectId) => {
      sql.run('DELETE FROM lent_sessions WHERE machine_id = @machineId AND project_id = @projectId', { machineId, projectId });
      sql.run('DELETE FROM project_copies WHERE machine_id = @machineId AND project_id = @projectId', { machineId, projectId });
    },
    saveLentSession: session => {
      linkedMachine(session.machineId);
      sql.run('DELETE FROM lent_sessions WHERE machine_id = @machineId AND session_id = @sessionId', { machineId: session.machineId, sessionId: session.sessionId });
      lentSessionsTable.insert(sql, session);
    },
    deleteLentSessions: ({ machineId, projectId, taskId }) => {
      sql.run(`DELETE FROM lent_sessions WHERE machine_id = @machineId AND project_id = @projectId ${taskId === undefined ? '' : 'AND task_id = @taskId'}`, {
        machineId,
        projectId,
        taskId,
      });
    },

    createHandover: handover => {
      linkedMachine(handover.machineId);
      handoversTable.insert(sql, { ...handover, updatedAt: handover.createdAt });
    },
    updateHandover: (id, patch, at) => {
      const { state } = need(read.handover(id), 'handover', id);
      if (patch.state !== undefined && !HANDOVER_NEXT[state].includes(patch.state)) {
        throw new OrcError('illegal_transition', `A handover that is ${state} can't become ${patch.state}`);
      }
      handoversTable.update(sql, id, patch, { updatedAt: at });
    },
    saveRelease: release => {
      const { projectId, epoch, handoverId } = release;
      const known = sql.value('SELECT 1 FROM handover_releases WHERE project_id = @projectId AND epoch = @epoch AND handover_id = @handoverId', { projectId, epoch, handoverId });
      if (known === undefined) releasesTable.insert(sql, release);
    },

    importProject: (rows, arrival) => {
      const earlier = read.project(arrival.projectId);
      if (earlier && earlier.mainState !== 'elsewhere') throw new OrcError('conflict', 'This computer decides about this project itself');
      storeArrived(sql, rows, arrival);
      // Whoever reads events from before would take old ones for news.
      writeMeta(sql, 'replayFloor', String(read.latestSeq()));
    },

    // Events ----------------------------------------------------------------
    emit: ({ type, payload, at, projectId, sessionId = null }) => {
      const checked = eventSchemas[type].safeParse(payload);
      if (!checked.success) throw new OrcError('internal', `The payload of "${type}" does not match its schema`, checked.error.issues);
      if (type.startsWith('turn.') && sessionId === null) throw new OrcError('internal', `"${type}" needs its session`);

      const rowKey = rowKeyOf(type, checked.data as typeof payload);
      // What a turn does now is no row of its own, and all of it can go later.
      const startsRow = rowKey !== null && type !== 'turn.activity' && sql.value('SELECT 1 FROM events WHERE row_key = @rowKey LIMIT 1', { rowKey }) === undefined;
      const row = { projectId, sessionId, type, payload: JSON.stringify(checked.data), at };
      sql.run(
        `INSERT INTO events (project_id, session_id, type, payload, created_at, row_key, starts_row, final)
         VALUES (@projectId, @sessionId, @type, @payload, @at, @rowKey, @startsRow, @final)`,
        {
          ...row,
          rowKey,
          startsRow: startsRow ? 1 : 0,
          final: type === 'turn.text' ? Number((checked.data as TurnText).final) : type === 'turn.activity' ? 0 : null,
        },
      );
      if (type === 'lead.resumed' && projectId !== null) restartTurnCounts(projectId);

      const event = storedEventOf({ seq: read.latestSeq(), ...row });
      onEvent(event);
      return event.seq;
    },
    pruneTextPieces: endedBefore => {
      const gone = sql.all<{ seq: number }>(
        `DELETE FROM events WHERE final = 0 AND starts_row = 0
           AND (type = 'turn.activity' OR EXISTS (SELECT 1 FROM events whole WHERE whole.row_key = events.row_key AND whole.final = 1))
           AND EXISTS (SELECT 1 FROM turns r WHERE r.id = events.payload ->> '$.turnId' AND r.ended_at < @endedBefore)
         RETURNING seq`,
        { endedBefore },
      );
      const highest = gone.reduce((max, { seq }) => Math.max(max, seq), read.replayFloor());
      if (gone.length > 0) writeMeta(sql, 'replayFloor', String(highest));
      return gone.length;
    },
  };
};
