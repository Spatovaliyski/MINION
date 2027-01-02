import type { Database } from 'better-sqlite3';

export interface Migration {
  /** Ascending. Once released, a migration never changes: add a new one instead. */
  version: number;
  name: string;
  sql: string;
}

const list = (...values: string[]): string => values.map(value => `'${value}'`).join(',');

/**
 * STRICT, so a wrong type fails at the write instead of surfacing later in a view.
 * Values that are only ever read as a whole (wait reasons, handoffs, config) are JSON text.
 */
const FOUNDATION = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  base_branch TEXT NOT NULL DEFAULT 'main',
  merge_policy TEXT NOT NULL DEFAULT 'manual' CHECK (merge_policy IN (${list('manual', 'lead', 'auto')})),
  full_access INTEGER NOT NULL DEFAULT 0 CHECK (full_access IN (0,1)),
  max_turns_per_hour INTEGER NOT NULL,
  lead_paused_reason TEXT,
  lead_wait TEXT NOT NULL DEFAULT '[]',
  lead_not_before INTEGER,
  -- Counted here, because times can't tell what came first within one millisecond.
  lead_turns INTEGER NOT NULL DEFAULT 0,
  config TEXT NOT NULL,
  rules TEXT NOT NULL DEFAULT '',
  copy_files TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  archived_at INTEGER
) STRICT;
-- A removed project must not block its name.
CREATE UNIQUE INDEX ux_projects_name ON projects(name) WHERE archived_at IS NULL;

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  alias TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN (${list('claude', 'codex')})),
  auth TEXT NOT NULL CHECK (auth IN (${list('subscription', 'api_key')})),
  home_dir TEXT NOT NULL,
  identity TEXT,
  plan TEXT,
  status TEXT NOT NULL DEFAULT 'signed_out' CHECK (status IN (${list('signed_out', 'signing_in', 'ready', 'expired')})),
  sandbox TEXT NOT NULL CHECK (sandbox IN (${list('ready', 'needs_setup', 'not_applicable')})),
  sandbox_note TEXT,
  checked_at INTEGER,
  login_expires_at INTEGER,
  max_parallel INTEGER NOT NULL,
  monthly_budget_usd REAL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  limited_until INTEGER,
  limit_strikes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  UNIQUE (id, provider, auth)
) STRICT;
CREATE UNIQUE INDEX ux_accounts_alias ON accounts(alias) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX ux_accounts_home ON accounts(home_dir) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX ux_accounts_identity ON accounts(provider, auth, identity) WHERE removed_at IS NULL AND identity IS NOT NULL;
CREATE UNIQUE INDEX ux_one_sign_in ON accounts(provider) WHERE status = 'signing_in' AND removed_at IS NULL;

CREATE TABLE quota_readings (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  minutes INTEGER,
  used_pct REAL, -- NULL = unknown
  resets_at INTEGER,
  model TEXT, -- NULL = every model
  source TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, label)
) STRICT;

CREATE TABLE start_failures (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  model TEXT CHECK (model <> ''), -- NULL = the provider's own choice
  signature TEXT NOT NULL,
  count INTEGER NOT NULL,
  reason TEXT NOT NULL,
  blocked INTEGER NOT NULL CHECK (blocked IN (0,1)),
  failed_at INTEGER NOT NULL
) STRICT;
-- NULL is never equal to NULL, so a plain key would allow many rows for the provider's own choice.
CREATE UNIQUE INDEX ux_start_failures ON start_failures(account_id, coalesce(model, ''));

CREATE TABLE roles (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read','write')),
  instructions TEXT NOT NULL DEFAULT '',
  model TEXT,
  PRIMARY KEY (project_id, name),
  CHECK (name <> 'lead' OR access = 'read')
) STRICT;

-- The primary key is the rule: one subscription and one API key per provider for each role.
CREATE TABLE role_bindings (
  project_id TEXT NOT NULL,
  role TEXT NOT NULL,
  provider TEXT NOT NULL,
  auth TEXT NOT NULL,
  account_id TEXT NOT NULL,
  rank INTEGER NOT NULL,
  PRIMARY KEY (project_id, role, provider, auth),
  UNIQUE (project_id, role, rank),
  FOREIGN KEY (project_id, role) REFERENCES roles(project_id, name) ON DELETE CASCADE,
  FOREIGN KEY (account_id, provider, auth) REFERENCES accounts(id, provider, auth)
) STRICT;
CREATE INDEX ix_role_bindings_account ON role_bindings(account_id);

-- role has no foreign key: finished tasks keep the name of a role that was deleted since.
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role <> 'lead'),
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN
    (${list('ready', 'running', 'verifying', 'review', 'merging', 'merged', 'needs_owner', 'cancelled')})),
  priority INTEGER NOT NULL DEFAULT 0,
  corrective_passes INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  nudges INTEGER NOT NULL DEFAULT 0,
  interruptions INTEGER NOT NULL DEFAULT 0,
  merge_recorded INTEGER NOT NULL DEFAULT 0 CHECK (merge_recorded IN (0,1)),
  not_before INTEGER,
  branch TEXT,
  worktree TEXT,
  base_sha TEXT,
  head_sha TEXT,
  submission TEXT,
  merge_sha TEXT,
  merge_base_sha TEXT,
  flags TEXT NOT NULL DEFAULT '[]',
  handoff TEXT,
  wait TEXT NOT NULL DEFAULT '[]',
  wait_until INTEGER,
  progress_note TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_tasks_board ON tasks(project_id, state, priority DESC);
CREATE INDEX ix_tasks_state ON tasks(state);

CREATE TABLE task_deps (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on),
  CHECK (task_id <> depends_on)
) STRICT;
CREATE INDEX ix_task_deps_on ON task_deps(depends_on);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE, -- NULL for the lead
  role TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  provider_ref TEXT,
  token_hash TEXT UNIQUE,
  title TEXT NOT NULL,
  handoff TEXT,
  cost_total_usd REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  archived_at INTEGER
) STRICT;
CREATE UNIQUE INDEX ux_one_open_lead ON sessions(project_id) WHERE task_id IS NULL AND ended_at IS NULL;
CREATE UNIQUE INDEX ux_one_open_task_session ON sessions(task_id) WHERE task_id IS NOT NULL AND ended_at IS NULL;
CREATE INDEX ix_sessions_project ON sessions(project_id, created_at);
CREATE INDEX ix_sessions_task ON sessions(task_id);

CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (${list('running', 'ok', 'error', 'limit', 'interrupted')})),
  error_kind TEXT CHECK (error_kind IN (${list('auth', 'overloaded', 'context_full', 'session_lost', 'sandbox', 'process', 'other')})),
  reason TEXT,
  cost_usd REAL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  CHECK ((state = 'running') = (ended_at IS NULL))
) STRICT;
CREATE UNIQUE INDEX ux_one_running_turn ON turns(session_id) WHERE state = 'running';
CREATE INDEX ix_turns_session ON turns(session_id, started_at);
CREATE INDEX ix_turns_started ON turns(started_at);
CREATE INDEX ix_turns_cost ON turns(ended_at) WHERE cost_usd IS NOT NULL;

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  sender TEXT NOT NULL,    -- 'owner' | 'system' | 'lead' | 'task:<id>'
  recipient TEXT NOT NULL, -- 'owner' | 'lead' | 'task:<id>'
  body TEXT NOT NULL,
  badge TEXT CHECK (badge IN (${list('update', 'needs_review', 'failed')})),
  source_turn TEXT REFERENCES turns(id) ON DELETE SET NULL,
  source_block TEXT,
  wakes INTEGER NOT NULL CHECK (wakes IN (0,1)),
  attempts INTEGER NOT NULL DEFAULT 0,
  delivered_turn TEXT REFERENCES turns(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_messages_inbox ON messages(project_id, recipient, created_at) WHERE delivered_turn IS NULL AND recipient <> 'owner';
CREATE INDEX ix_messages_session ON messages(session_id);
CREATE INDEX ix_messages_delivered ON messages(delivered_turn) WHERE delivered_turn IS NOT NULL;
CREATE INDEX ix_messages_source ON messages(source_turn, source_block) WHERE source_turn IS NOT NULL;
CREATE INDEX ix_messages_task ON messages(task_id);
CREATE INDEX ix_messages_recipient ON messages(recipient);
CREATE INDEX ix_messages_sender ON messages(sender);

CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  audience TEXT NOT NULL CHECK (audience IN ('owner','lead')),
  asked_by TEXT NOT NULL,
  body TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  answer TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  CHECK ((answer IS NULL) = (answered_at IS NULL))
) STRICT;
CREATE INDEX ix_questions_open ON questions(project_id) WHERE answered_at IS NULL;
CREATE INDEX ix_questions_turn ON questions(turn_id);
CREATE INDEX ix_questions_session ON questions(session_id);

CREATE TABLE holds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE, -- NULL = every task in the project
  question_id TEXT REFERENCES questions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (${list('owner_question', 'lead_question', 'owner_testing', 'owner_paused', 'base_blocked')})),
  created_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  expires_at INTEGER,
  released_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (kind <> 'owner_testing' OR (created_by = 'owner' AND expires_at IS NOT NULL)),
  CHECK (kind NOT IN ('owner_question','lead_question') OR question_id IS NOT NULL)
) STRICT;
CREATE INDEX ix_holds_active ON holds(project_id) WHERE released_at IS NULL;
CREATE INDEX ix_holds_question ON holds(question_id) WHERE question_id IS NOT NULL;
CREATE INDEX ix_holds_task ON holds(task_id);

CREATE TABLE gate_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK (phase IN ('verify','merge')),
  gate TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN (${list('running', 'passed', 'failed', 'timeout', 'aborted')})),
  exit_code INTEGER,
  log_path TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  -- IS, not =: a NULL exit code would make the comparison NULL, which passes a CHECK.
  CHECK (status <> 'passed' OR exit_code IS 0)
) STRICT;
CREATE INDEX ix_gate_runs_commit ON gate_runs(task_id, commit_sha);
CREATE INDEX ix_gate_runs_running ON gate_runs(status) WHERE status = 'running';

-- kind and head_sha are read out of detail, so they can't disagree with what the owner saw.
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  kind TEXT NOT NULL GENERATED ALWAYS AS (detail ->> '$.kind') STORED CHECK (kind IN (${list('command', 'file_change', 'tool', 'merge')})),
  head_sha TEXT GENERATED ALWAYS AS (detail ->> '$.headSha') STORED,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (${list('pending', 'allowed', 'denied', 'expired')})),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  CHECK (CASE kind WHEN 'merge' THEN task_id IS NOT NULL AND head_sha IS NOT NULL AND turn_id IS NULL ELSE turn_id IS NOT NULL END)
) STRICT;
CREATE INDEX ix_approvals_pending ON approvals(project_id) WHERE status = 'pending';
CREATE INDEX ix_approvals_merge ON approvals(task_id, head_sha) WHERE kind = 'merge';

CREATE TABLE processes (
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  marker TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (${list('claude', 'codex', 'gate', 'setup', 'sign_in')})),
  account_id TEXT,
  turn_id TEXT,
  gate_run_id TEXT,
  PRIMARY KEY (pid, started_at)
) STRICT;

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE tool_calls (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (session_id, key)
) STRICT;

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('local','remote')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT;

-- AUTOINCREMENT, so a number is never given out twice, whatever gets pruned.
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT,
  session_id TEXT,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- The transcript row this event belongs to, and whether it is the first event of that row.
  row_key TEXT,
  starts_row INTEGER NOT NULL DEFAULT 0 CHECK (starts_row IN (0,1)),
  -- Of turn.text only: 0 for a piece, 1 for the whole block.
  final INTEGER
) STRICT;
CREATE INDEX ix_events_row ON events(row_key, seq) WHERE row_key IS NOT NULL;
CREATE INDEX ix_events_timeline ON events(session_id, seq) WHERE starts_row = 1;
CREATE INDEX ix_events_pieces ON events(row_key) WHERE final = 0 AND starts_row = 0;

-- What the team remembers. No project: it counts for all of them.
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK (pinned IN (0,1)),
  approved INTEGER NOT NULL CHECK (approved IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- IS, not =: a missing author would make the comparison NULL, which passes a CHECK.
  CHECK (approved = 1 OR (project_id IS NULL AND author ->> '$.by' IS 'agent'))
) STRICT;
CREATE INDEX ix_notes_project ON notes(project_id);

CREATE TABLE brain_status (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL
) STRICT;

CREATE TABLE brain_files (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  entry TEXT NOT NULL,
  UNIQUE (project_id, path)
) STRICT;
-- Its rowid is brain_files.id. The path column holds search words, not only the path.
CREATE VIRTUAL TABLE brain_fts USING fts5(
  project_id UNINDEXED, path, symbols, headings, tokenize = 'unicode61'
);
-- A virtual table has no foreign keys, so this is what keeps the words of a deleted file from staying behind.
CREATE TRIGGER tr_brain_files_deleted AFTER DELETE ON brain_files BEGIN
  DELETE FROM brain_fts WHERE rowid = old.id;
END;
`;

/** The column holds a model of Claude. Everything else can only be one of Codex. */
const isClaudeModel = (column: string): string =>
  `(${['claude', 'fable', 'opus', 'sonnet', 'haiku'].map(part => `instr(lower(${column}), '${part}') > 0`).join(' OR ')})`;

/**
 * A role had one model for all its accounts, also for those of the other provider, where it could
 * not work. Each account keeps it only where its provider can know it. A failed start with a model
 * of the other provider says nothing any more, but would still hold back an account without a model.
 */
const MODEL_PER_ACCOUNT = `
ALTER TABLE accounts ADD COLUMN models TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN model TEXT;
-- NULL = the provider's own choice
ALTER TABLE role_bindings ADD COLUMN model TEXT;
UPDATE role_bindings SET model = (
  SELECT r.model FROM roles r
  WHERE r.project_id = role_bindings.project_id AND r.name = role_bindings.role
    AND ${isClaudeModel('r.model')} = (role_bindings.provider = 'claude'));
ALTER TABLE roles DROP COLUMN model;
DELETE FROM start_failures WHERE model IS NOT NULL
  AND ${isClaudeModel('model')} <> (SELECT provider = 'claude' FROM accounts WHERE id = account_id);
`;

/** SQLite compares text byte by byte, so other case or one more space makes another command. */
const COMMAND_RULES = `
CREATE TABLE command_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  shell TEXT NOT NULL CHECK (shell IN (${list('bash', 'powershell', 'codex')})),
  folder TEXT NOT NULL,
  command TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, shell, folder, command)
) STRICT;
`;

/** Every column of `tasks`, for copying them. `rowid` too: lists and ties go by it. */
const TASK_COLUMNS = [
  'rowid', 'id', 'project_id', 'role', 'title', 'brief', 'acceptance', 'state', 'priority', 'corrective_passes', 'error_count', 'nudges',
  'interruptions', 'merge_recorded', 'not_before', 'branch', 'worktree', 'base_sha', 'head_sha', 'submission', 'merge_sha', 'merge_base_sha',
  'flags', 'handoff', 'wait', 'wait_until', 'progress_note', 'last_error', 'created_at', 'updated_at', 'model',
].join(', ');

/** Said to have a commit, but it is the one they started from. A merge that has begun finds that out by itself. */
const WITHOUT_COMMIT = `head_sha = base_sha AND state NOT IN (${list('merging', 'merged', 'cancelled')})`;

/**
 * Tasks can end without a merge when they changed nothing. SQLite can't change a CHECK, so the table
 * is made anew. Foreign keys are off during that and name the table, so they mean the new one afterwards.
 */
const CLOSED_TASKS = `
CREATE TABLE tasks_new (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role <> 'lead'),
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN
    (${list('ready', 'running', 'verifying', 'review', 'merging', 'merged', 'needs_owner', 'cancelled', 'closed')})),
  priority INTEGER NOT NULL DEFAULT 0,
  corrective_passes INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  nudges INTEGER NOT NULL DEFAULT 0,
  interruptions INTEGER NOT NULL DEFAULT 0,
  merge_recorded INTEGER NOT NULL DEFAULT 0 CHECK (merge_recorded IN (0,1)),
  not_before INTEGER,
  branch TEXT,
  worktree TEXT,
  base_sha TEXT,
  head_sha TEXT, -- NULL = no commit of its own
  submission TEXT,
  merge_sha TEXT,
  merge_base_sha TEXT,
  flags TEXT NOT NULL DEFAULT '[]',
  handoff TEXT,
  wait TEXT NOT NULL DEFAULT '[]',
  wait_until INTEGER,
  progress_note TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  model TEXT
) STRICT;
INSERT INTO tasks_new (${TASK_COLUMNS}) SELECT ${TASK_COLUMNS} FROM tasks ORDER BY rowid;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
CREATE INDEX ix_tasks_board ON tasks(project_id, state, priority DESC);
CREATE INDEX ix_tasks_state ON tasks(state);

UPDATE approvals SET status = 'expired', decided_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE kind = 'merge' AND status = 'pending' AND task_id IN (SELECT id FROM tasks WHERE ${WITHOUT_COMMIT});
-- One in review is checked again, because only that tells the Manager that there is something to close.
UPDATE tasks SET head_sha = NULL, state = iif(state = 'review', 'verifying', state) WHERE ${WITHOUT_COMMIT};
`;

/** Until now a session without a task was always the Manager's. */
const ROLE_CHATS = `
DROP INDEX ux_one_open_lead;
CREATE UNIQUE INDEX ux_one_open_lead ON sessions(project_id) WHERE role = 'lead' AND ended_at IS NULL;
CREATE UNIQUE INDEX ux_one_open_role_session ON sessions(project_id, role) WHERE task_id IS NULL AND role <> 'lead' AND ended_at IS NULL;

-- The conversation with a role that has no task. The lead's own state is in projects.
CREATE TABLE role_chats (
  project_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role <> 'lead'),
  paused_reason TEXT,
  wait TEXT NOT NULL DEFAULT '[]',
  not_before INTEGER,
  -- In a row, for the loop limit.
  turns INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, role),
  FOREIGN KEY (project_id, role) REFERENCES roles(project_id, name) ON DELETE CASCADE
) STRICT;
`;

/** The defaults are how every team worked before: all report to the Manager, and only it is asked. */
const HIERARCHY = `
ALTER TABLE roles ADD COLUMN reports_to TEXT NOT NULL DEFAULT 'lead' CHECK (reports_to IN ('lead','owner'));
ALTER TABLE roles ADD COLUMN contacts TEXT NOT NULL DEFAULT '[]';
-- Beside audience 'lead': the role that was asked instead of the Manager.
ALTER TABLE questions ADD COLUMN asked_role TEXT;
-- Like lead_turns, for the turns that were started by an answer of a role.
ALTER TABLE projects ADD COLUMN lead_answers INTEGER NOT NULL DEFAULT 0;
`;

/**
 * A task ends in a change or in a report. The table is made anew for the same reason as before. What a
 * report can never have is part of it, so that no mistake can count one as checked, merged or closed.
 */
const REPORT_TASKS = `
CREATE TABLE tasks_new (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role <> 'lead'),
  kind TEXT NOT NULL DEFAULT 'change',
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready',
  priority INTEGER NOT NULL DEFAULT 0,
  corrective_passes INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  nudges INTEGER NOT NULL DEFAULT 0,
  interruptions INTEGER NOT NULL DEFAULT 0,
  merge_recorded INTEGER NOT NULL DEFAULT 0 CHECK (merge_recorded IN (0,1)),
  not_before INTEGER,
  branch TEXT,
  worktree TEXT,
  base_sha TEXT,
  head_sha TEXT, -- NULL = no commit of its own
  submission TEXT,
  merge_sha TEXT,
  merge_base_sha TEXT,
  flags TEXT NOT NULL DEFAULT '[]',
  handoff TEXT,
  wait TEXT NOT NULL DEFAULT '[]',
  wait_until INTEGER,
  progress_note TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  model TEXT,
  CHECK (
    (kind = 'change' AND state IN (${list('ready', 'running', 'verifying', 'review', 'merging', 'merged', 'needs_owner', 'cancelled', 'closed')}))
    OR (kind = 'report' AND state IN (${list('ready', 'running', 'review', 'accepted', 'needs_owner', 'cancelled')})
      AND branch IS NULL AND worktree IS NULL AND head_sha IS NULL))
) STRICT;
INSERT INTO tasks_new (${TASK_COLUMNS}) SELECT ${TASK_COLUMNS} FROM tasks ORDER BY rowid;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
CREATE INDEX ix_tasks_board ON tasks(project_id, state, priority DESC);
CREATE INDEX ix_tasks_state ON tasks(state);
`;

const text = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** The texts that came with the roles of a new project until now, and what they are from now on. */
const ROLE_TEXTS = [
  {
    from: `Turn the owner's goal into the smallest set of tasks that reaches it, and give each to the role that fits.
When a goal changes what people see or how they use it, start with a task for the Designer, and let the Developer's tasks depend on it.
Tell the owner in plain words what you planned, what is finished and what is stuck. Keep it short.`,
    to: `Turn the owner's goal into the smallest set of tasks that reaches it, and give each to the role that fits.
Give the Designer a task only when the look or the flow is still undecided and more than one screen depends on it.
Tell the owner in plain words what you planned and what is stuck. Keep it short.`,
  },
  {
    from: `You build what the task asks for, in the style of the code around it.
Read the design notes the task names before you start.
Add or adapt tests for what you change. Prefer a small, complete change to a large one.`,
    to: `You build what the task asks for. Follow the repository's own style rules. Where there are none, follow the style of the code around it.
Read the design notes the task names before you start.
Add or adapt tests for what you change. Prefer a small, complete change to a large one.`,
  },
];

/**
 * The Manager is woken only when it can do something, and the page shows what a task has used. A role
 * text is replaced only while it is still exactly ours: what the owner has written or changed stays.
 */
const LEANER_TURNS = `
ALTER TABLE tasks ADD COLUMN plan_after INTEGER NOT NULL DEFAULT 0 CHECK (plan_after IN (0,1));
-- When these were planned, every merge woke the Manager, and it may count on that.
UPDATE tasks SET plan_after = 1 WHERE state NOT IN (${list('merged', 'accepted', 'closed', 'cancelled')})
  AND NOT EXISTS (SELECT 1 FROM roles r WHERE r.project_id = tasks.project_id AND r.name = tasks.role AND r.reports_to = 'owner');
-- Tasks the Manager has created since the owner last wrote to it. Counted here for the same reason as lead_turns.
ALTER TABLE projects ADD COLUMN goal_tasks INTEGER NOT NULL DEFAULT 0;

-- NULL = the provider didn't say
ALTER TABLE turns ADD COLUMN input_tokens INTEGER;
ALTER TABLE turns ADD COLUMN cached_tokens INTEGER;
ALTER TABLE turns ADD COLUMN cache_write_tokens INTEGER;
ALTER TABLE turns ADD COLUMN output_tokens INTEGER;
-- Every list of tasks adds these up. They come after the prompt in a row, and with this no prompt has to be read for that.
CREATE INDEX ix_turns_tokens ON turns(session_id, input_tokens, cached_tokens, cache_write_tokens, output_tokens) WHERE input_tokens IS NOT NULL;

${ROLE_TEXTS.map(({ from, to }) => `UPDATE roles SET instructions = ${text(to)} WHERE instructions = ${text(from)};`).join('\n')}
`;

/** Who reviews: the project's choice, and that of a single task. NULL = as in the project. */
const REVIEW_CHOICE = `
ALTER TABLE projects ADD COLUMN lead_reviews INTEGER NOT NULL DEFAULT 1 CHECK (lead_reviews IN (0,1));
ALTER TABLE tasks ADD COLUMN lead_reviews INTEGER CHECK (lead_reviews IN (0,1));
`;

/** NULL = as the provider usually does. */
const EFFORT_PER_ROLE = `
ALTER TABLE role_bindings ADD COLUMN effort TEXT CHECK (effort <> '');
`;

/** How full the conversation is, as JSON. NULL until a turn could tell. */
const CONTEXT_USE = `
ALTER TABLE sessions ADD COLUMN context TEXT CHECK (context IS NULL OR json_valid(context));
`;

/** Pictures of messages and tasks. Their files lie in the data folder, named after the id. */
const PICTURES = `
CREATE TABLE pictures (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages (id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  given_session TEXT,
  failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  CHECK ((message_id IS NULL) <> (task_id IS NULL))
) STRICT;
CREATE INDEX pictures_message ON pictures (message_id);
CREATE INDEX pictures_task ON pictures (task_id);
`;

/**
 * The goal a task and a turn are part of: the id of the owner's message that began it. NULL = none, or from
 * before goals were counted. `review`: a turn of the Manager that it was woken for only to review.
 */
const TOKEN_GOALS = `
ALTER TABLE projects ADD COLUMN goal_id TEXT;
ALTER TABLE tasks ADD COLUMN goal_id TEXT;
ALTER TABLE turns ADD COLUMN goal_id TEXT;
ALTER TABLE turns ADD COLUMN review INTEGER NOT NULL DEFAULT 0 CHECK (review IN (0,1));
-- A turn that ended well still has its messages, so old reviews are told apart too. The others gave theirs back.
UPDATE turns SET review = 1 WHERE id IN (
  SELECT m.delivered_turn FROM messages m JOIN turns r ON r.id = m.delivered_turn JOIN sessions s ON s.id = r.session_id
  WHERE m.wakes = 1 AND s.task_id IS NULL AND s.role = 'lead'
  GROUP BY m.delivered_turn HAVING min(m.idempotency_key LIKE 'review:%') = 1);
-- All that the totals read, so that no prompt has to be read for them.
CREATE INDEX ix_turns_usage ON turns(session_id, state, goal_id, review, input_tokens, cached_tokens, cache_write_tokens, output_tokens);
`;

/** The last goal of a project that came to its end. What is over by now is not news to anybody. */
const DONE_GOALS = `
ALTER TABLE projects ADD COLUMN done_goal_id TEXT;
UPDATE projects AS p SET done_goal_id = goal_id
  WHERE EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.goal_id = p.goal_id)
    AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.goal_id = p.goal_id AND t.state NOT IN (${list('merged', 'accepted', 'closed', 'cancelled')}));
`;

/**
 * A project can do without its team, and a role can be switched off. The defaults are how it was before.
 * The agent that works without the team is made when the owner first asks for it.
 */
const DIRECT_AGENT = `
ALTER TABLE projects ADD COLUMN mode TEXT NOT NULL DEFAULT 'team' CHECK (mode IN ('team','direct'));
ALTER TABLE roles ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1) AND (active = 1 OR name <> 'lead'));
`;

/** Full access becomes one of three answers to who decides what a turn asks for. */
const APPROVAL_MODE = `
ALTER TABLE projects ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'ask' CHECK (approval_mode IN ('ask','auto','full'));
UPDATE projects SET approval_mode = 'full' WHERE full_access = 1;
ALTER TABLE projects DROP COLUMN full_access;
`;

/**
 * The skills an agent has used in a conversation, as a JSON list of names, and copies of the pictures it
 * looked at. Apart from `pictures`: those belong to a message or task and stay as long as it does.
 */
const SEEN_BY_AGENTS = `
ALTER TABLE sessions ADD COLUMN skills TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(skills));
CREATE TABLE seen_pictures (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX seen_pictures_session ON seen_pictures (session_id);
CREATE INDEX seen_pictures_project ON seen_pictures (project_id);
`;

/** An option was only its text. Now it can have an explanation and be recommended, and a question can have context and take several answers. */
const QUESTION_CHOICES = `
ALTER TABLE questions ADD COLUMN context TEXT;
ALTER TABLE questions ADD COLUMN multiple INTEGER NOT NULL DEFAULT 0 CHECK (multiple IN (0, 1));
UPDATE questions SET options = (SELECT json_group_array(json_object('label', o.value) ORDER BY o.key) FROM json_each(questions.options) o) WHERE options <> '[]';
`;

const APPROVAL_COLUMNS = ['rowid', 'id', 'project_id', 'turn_id', 'task_id', 'title', 'detail', 'status', 'created_at', 'decided_at'].join(', ');

/**
 * Pushing. Nothing is pushed in a project that is here already before the owner says so. A request to push
 * belongs to a project alone, which the CHECK of `approvals` didn't know, so that table is made anew.
 */
const PUSHES = `
ALTER TABLE projects ADD COLUMN push_policy TEXT NOT NULL DEFAULT 'ask' CHECK (push_policy IN ('ask','auto'));
ALTER TABLE tasks ADD COLUMN may_push INTEGER NOT NULL DEFAULT 0 CHECK (may_push IN (0,1) AND (may_push = 0 OR kind = 'change'));

CREATE TABLE approvals_new (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  kind TEXT NOT NULL GENERATED ALWAYS AS (detail ->> '$.kind') STORED CHECK (kind IN (${list('command', 'file_change', 'tool', 'merge', 'push')})),
  head_sha TEXT GENERATED ALWAYS AS (detail ->> '$.headSha') STORED,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (${list('pending', 'allowed', 'denied', 'expired')})),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  -- "Approve and push": what the owner saw waiting, as JSON.
  push_wish TEXT CHECK (push_wish IS NULL OR (kind = 'merge' AND status = 'allowed' AND json_valid(push_wish))),
  CHECK (CASE kind
    WHEN 'merge' THEN task_id IS NOT NULL AND head_sha IS NOT NULL AND turn_id IS NULL
    WHEN 'push' THEN task_id IS NULL AND head_sha IS NOT NULL AND turn_id IS NULL
    ELSE turn_id IS NOT NULL END)
) STRICT;
INSERT INTO approvals_new (${APPROVAL_COLUMNS}) SELECT ${APPROVAL_COLUMNS} FROM approvals ORDER BY rowid;
DROP TABLE approvals;
ALTER TABLE approvals_new RENAME TO approvals;
CREATE INDEX ix_approvals_pending ON approvals(project_id) WHERE status = 'pending';
CREATE INDEX ix_approvals_merge ON approvals(task_id, head_sha) WHERE kind = 'merge';
CREATE UNIQUE INDEX ux_one_open_push ON approvals(project_id) WHERE kind = 'push' AND status = 'pending';

CREATE TABLE pushes (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  due TEXT,
  id TEXT,
  choice TEXT CHECK (choice IS NULL OR json_valid(choice)),
  by TEXT CHECK (by IN (${list('button', 'request', 'merge', 'auto', 'lead')})),
  state TEXT NOT NULL DEFAULT 'idle' CHECK (state IN (${list('idle', 'wanted', 'failed')})),
  attempts INTEGER NOT NULL DEFAULT 0,
  not_before INTEGER,
  failure TEXT,
  -- Nothing can be pushed without somebody's permission for exact commits.
  CHECK (CASE state WHEN 'idle' THEN choice IS NULL ELSE choice IS NOT NULL AND id IS NOT NULL AND by IS NOT NULL END)
) STRICT;
`;

const NOTE_COLUMNS = ['rowid', 'id', 'project_id', 'text', 'author', 'pinned', 'approved', 'created_at', 'updated_at'].join(', ');

/** Tasks that are merged on top of each other and checked together. All three are set or none. */
const MERGE_STACKS = `
ALTER TABLE tasks ADD COLUMN stack_sha TEXT;
ALTER TABLE tasks ADD COLUMN stack_base_sha TEXT CHECK ((stack_base_sha IS NULL) = (stack_sha IS NULL));
ALTER TABLE tasks ADD COLUMN stack_top_sha TEXT CHECK ((stack_top_sha IS NULL) = (stack_sha IS NULL));
`;

/**
 * What each turn was started with, as JSON (`TurnSetup`), and the effort of a task. The levels in the lists of
 * models were only ids. They get a name to be shown by until the provider is asked again, which is soon after the start.
 */
const TURN_SETUP = `
ALTER TABLE turns ADD COLUMN setup TEXT CHECK (json_valid(setup));
ALTER TABLE tasks ADD COLUMN effort TEXT CHECK (effort <> '');
UPDATE accounts SET models = (
  SELECT json_group_array(json(CASE WHEN json_type(m.value, '$.efforts') = 'array'
    THEN json_set(m.value, '$.efforts', json((
      SELECT json_group_array(json_object('id', e.value, 'name', upper(substr(e.value, 1, 1)) || substr(e.value, 2)) ORDER BY e.key)
      FROM json_each(m.value, '$.efforts') e)))
    ELSE m.value END) ORDER BY m.key)
  FROM json_each(accounts.models) m);
`;

/**
 * Other computers that run MINION: who is linked and what each lends the other, work that is done there, and the handover of a
 * project to another main. Everything there is so far belongs to this computer, which the defaults say.
 *
 * `machine_id` is always the other computer, and NULL is this one. A row of `machines` is never deleted, so it can always be named.
 * The ids of projects and tasks that come from another main mean nothing here and refer to no row.
 */
const LINKED_MACHINES = `
CREATE TABLE machines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pin TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  addresses TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(addresses)),
  system TEXT NOT NULL CHECK (system IN (${list('windows', 'macos', 'linux')})),
  version TEXT NOT NULL,
  -- What this computer does for it. Nothing, unless its owner says so.
  lend_mode TEXT NOT NULL DEFAULT 'off' CHECK (lend_mode IN (${list('off', 'checks', 'custom')})),
  lend_reports INTEGER NOT NULL DEFAULT 0 CHECK (lend_reports IN (0,1)),
  lend_roles TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(lend_roles)),
  lend_slots INTEGER NOT NULL DEFAULT 1 CHECK (lend_slots >= 1),
  lend_full INTEGER NOT NULL DEFAULT 0 CHECK (lend_full IN (0,1)),
  lend_foreign INTEGER NOT NULL DEFAULT 0 CHECK (lend_foreign IN (0,1)),
  lend_accounts TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(lend_accounts)),
  -- What it does for this one, as it says itself.
  offer TEXT CHECK (json_valid(offer)),
  paired_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER,
  revoked_why TEXT CHECK (revoked_why IN (${list('unlinked', 'key_copied')})),
  CHECK ((revoked_at IS NULL) = (revoked_why IS NULL)),
  -- Nothing is lent to a computer that is no longer linked.
  CHECK (revoked_at IS NULL OR lend_mode = 'off')
) STRICT;

CREATE TABLE machine_accounts (
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  account_key TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN (${list('claude', 'codex')})),
  auth TEXT NOT NULL CHECK (auth IN (${list('subscription', 'api_key')})),
  signed_in INTEGER NOT NULL CHECK (signed_in IN (0,1)),
  can_write INTEGER NOT NULL CHECK (can_write IN (0,1)),
  sandbox TEXT NOT NULL CHECK (sandbox IN (${list('ready', 'needs_setup', 'not_applicable')})),
  limited_until INTEGER,
  models TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(models)),
  readings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(readings)),
  PRIMARY KEY (machine_id, account_key)
) STRICT;

-- The helpers of a project.
CREATE TABLE project_machines (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL REFERENCES machines(id),
  send_ignored INTEGER NOT NULL DEFAULT 0 CHECK (send_ignored IN (0,1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, machine_id)
) STRICT;
CREATE INDEX ix_project_machines_machine ON project_machines(machine_id);

-- What a helper has to delete, until it says that it has. Without a task: the whole project.
CREATE TABLE machine_forgets (
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  task_id TEXT,
  epoch INTEGER NOT NULL CHECK (epoch >= 0),
  why TEXT CHECK (why IN (${list('unshared', 'removed', 'moved')})),
  created_at INTEGER NOT NULL,
  CHECK ((task_id IS NULL) = (why IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX ux_machine_forgets ON machine_forgets(machine_id, project_id, coalesce(task_id, ''));

-- Projects of other mains. The same one can come from two of them, and then there are two copies.
CREATE TABLE project_copies (
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  main_epoch INTEGER NOT NULL CHECK (main_epoch >= 1),
  roles TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(roles)),
  last_used_at INTEGER,
  PRIMARY KEY (machine_id, project_id)
) STRICT;

CREATE TABLE lent_sessions (
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  provider_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (machine_id, session_id)
) STRICT;

-- One run on a helper. in: this computer is the helper.
CREATE TABLE remote_jobs (
  machine_id TEXT NOT NULL REFERENCES machines(id),
  id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  project_id TEXT NOT NULL,
  task_id TEXT,
  turn_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN (${list('check', 'report', 'change')})),
  epoch INTEGER NOT NULL CHECK (epoch >= 1),
  state TEXT NOT NULL DEFAULT 'offered' CHECK (state IN (${list('offered', 'running', 'done', 'lost', 'cancelled')})),
  last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  sent_seq INTEGER NOT NULL DEFAULT 0 CHECK (sent_seq >= 0),
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (machine_id, id),
  CHECK ((state IN ('offered','running')) = (ended_at IS NULL)),
  CHECK (task_id IS NOT NULL OR (direction = 'in' AND kind = 'check'))
) STRICT;
CREATE INDEX ix_remote_jobs_open ON remote_jobs(direction, project_id) WHERE ended_at IS NULL;
-- No task is ever worked on by two helpers at once.
CREATE UNIQUE INDEX ux_one_remote_worker ON remote_jobs(task_id) WHERE direction = 'out' AND kind <> 'check' AND ended_at IS NULL;

CREATE TABLE handovers (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  project_name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  machine_id TEXT NOT NULL REFERENCES machines(id),
  state TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN (${list('proposed', 'accepted', 'draining', 'copying', 'prepared', 'released', 'done', 'cancelled')})),
  problem TEXT CHECK (problem IN (${list('expired', 'refused', 'stopped', 'disconnected', 'unlinked', 'version', 'folder', 'disk', 'data', 'failed')})),
  epoch INTEGER NOT NULL CHECK (epoch >= 2),
  root_path TEXT,
  digest TEXT,
  review TEXT CHECK (json_valid(review)),
  confirmed_at INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (problem IS NULL OR state = 'cancelled'),
  CHECK (confirmed_at IS NULL OR (direction = 'in' AND state = 'done'))
) STRICT;
CREATE INDEX ix_handovers_project ON handovers(project_id);
CREATE UNIQUE INDEX ux_one_open_handover ON handovers(project_id) WHERE state NOT IN ('done','cancelled');

-- Who gave a project to whom, signed. With the keys, because a computer can get another one. Two can claim the same epoch.
CREATE TABLE handover_releases (
  project_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch >= 2),
  handover_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  signature TEXT NOT NULL,
  old_key TEXT,
  new_pin TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, epoch, handover_id)
) STRICT;

ALTER TABLE projects ADD COLUMN main_machine_id TEXT REFERENCES machines(id);
ALTER TABLE projects ADD COLUMN main_state TEXT NOT NULL DEFAULT 'here'
  CHECK (main_state IN (${list('here', 'moving', 'arrived', 'elsewhere', 'conflict')}) AND (main_state = 'here') = (main_machine_id IS NULL));
ALTER TABLE projects ADD COLUMN main_epoch INTEGER NOT NULL DEFAULT 1 CHECK (main_epoch >= 1);
-- NULL = the usual ones
ALTER TABLE projects ADD COLUMN helper_gates TEXT CHECK (json_valid(helper_gates));

ALTER TABLE tasks ADD COLUMN machine_id TEXT REFERENCES machines(id);
ALTER TABLE tasks ADD COLUMN run_epoch INTEGER NOT NULL DEFAULT 0 CHECK (run_epoch >= 0);
ALTER TABLE tasks ADD COLUMN from_helper INTEGER NOT NULL DEFAULT 0 CHECK (from_helper IN (0,1));
CREATE INDEX ix_tasks_machine ON tasks(machine_id) WHERE machine_id IS NOT NULL;
CREATE TABLE task_makers (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL REFERENCES machines(id),
  PRIMARY KEY (task_id, machine_id)
) STRICT;

ALTER TABLE turns ADD COLUMN machine_id TEXT REFERENCES machines(id);
ALTER TABLE gate_runs ADD COLUMN machine_id TEXT REFERENCES machines(id);
-- A merge and a push are asked for by this computer alone.
ALTER TABLE approvals ADD COLUMN machine_id TEXT REFERENCES machines(id) CHECK (machine_id IS NULL OR turn_id IS NOT NULL);

-- What an agent on a helper noted waits for the owner, also in its own project. The CHECK didn't know that.
CREATE TABLE notes_new (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK (pinned IN (0,1)),
  approved INTEGER NOT NULL CHECK (approved IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- IS, not =: a missing author would make the comparison NULL, which passes a CHECK.
  CHECK (approved = 1 OR (author ->> '$.by' IS 'agent' AND (project_id IS NULL OR author ->> '$.machineId' IS NOT NULL)))
) STRICT;
INSERT INTO notes_new (${NOTE_COLUMNS}) SELECT ${NOTE_COLUMNS} FROM notes ORDER BY rowid;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;
CREATE INDEX ix_notes_project ON notes(project_id);
`;

/**
 * What the Manager did with a command of a turn with full access, as `LeadPart`. The CHECK is the last lock: no code can give it
 * a part in anything else than a command that the check was not certain about. The other two are for what such a turn asks the owner:
 * until when it waits, and that nobody answered. That can only be a no.
 */
const LEAD_REQUESTS = `
ALTER TABLE approvals ADD COLUMN lead TEXT CHECK (lead IS NULL OR coalesce(
  json_valid(lead) AND task_id IS NOT NULL AND turn_id IS NOT NULL
  AND detail ->> '$.kind' = 'command' AND detail ->> '$.danger.isCertain' = 0
  AND CASE lead ->> '$.did'
    WHEN 'allowed' THEN status = 'allowed'
    WHEN 'denied' THEN status = 'denied'
    ELSE lead ->> '$.did' IN (${list('asked', 'passed_on', 'no_answer')}) END, 0));
ALTER TABLE approvals ADD COLUMN owner_until INTEGER CHECK (owner_until IS NULL OR (task_id IS NOT NULL AND turn_id IS NOT NULL));
ALTER TABLE approvals ADD COLUMN unanswered INTEGER NOT NULL DEFAULT 0 CHECK (unanswered IN (0, 1) AND (unanswered = 0 OR (status = 'denied' AND owner_until IS NOT NULL)));
CREATE INDEX ix_approvals_full ON approvals(task_id) WHERE lead IS NOT NULL OR owner_until IS NOT NULL;
`;

/** How often a check or a merge had to begin again, as JSON (`Setbacks`). Kept over a restart, or a lasting fault would never end. */
const SETBACKS = `
ALTER TABLE tasks ADD COLUMN setbacks TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(setbacks));
`;

/**
 * What the work of a job was offered with: a change of what is lent has to find the jobs that it no longer covers. `asked` is what a check
 * was given out for (`AskedCheck`).
 */
const JOB_TERMS = `
ALTER TABLE remote_jobs ADD COLUMN role TEXT;
ALTER TABLE remote_jobs ADD COLUMN is_full INTEGER NOT NULL DEFAULT 0 CHECK (is_full IN (0,1));
ALTER TABLE remote_jobs ADD COLUMN is_foreign INTEGER NOT NULL DEFAULT 0 CHECK (is_foreign IN (0,1));
ALTER TABLE remote_jobs ADD COLUMN account_id TEXT REFERENCES accounts(id);
ALTER TABLE remote_jobs ADD COLUMN asked TEXT CHECK (asked IS NULL OR (json_valid(asked) AND kind = 'check'));
`;

/** An agent's own to-do list, as JSON, NULL while it has none. And whether the agents of a project are asked to keep one. */
const AGENT_TODOS = `
ALTER TABLE sessions ADD COLUMN todo TEXT CHECK (todo IS NULL OR json_valid(todo));
ALTER TABLE projects ADD COLUMN agent_todos INTEGER NOT NULL DEFAULT 1 CHECK (agent_todos IN (0,1));
`;

/** How long a task has been checked or merged. For those from before, the last change is the closest there is. */
const STATE_SINCE = `
ALTER TABLE tasks ADD COLUMN state_since INTEGER NOT NULL DEFAULT 0;
UPDATE tasks SET state_since = updated_at;
`;

/** The Manager also answers about commands in which the check found nothing, so the rule for its part changes: only what is dangerous for certain is out. */
const LEAD_MODES = `
DROP INDEX ix_approvals_full;
ALTER TABLE approvals RENAME COLUMN lead TO old_lead;
ALTER TABLE approvals ADD COLUMN lead TEXT CHECK (lead IS NULL OR coalesce(
  json_valid(lead) AND task_id IS NOT NULL AND turn_id IS NOT NULL
  AND detail ->> '$.kind' = 'command' AND coalesce(detail ->> '$.danger.isCertain', 0) = 0
  AND CASE lead ->> '$.did'
    WHEN 'allowed' THEN status = 'allowed'
    WHEN 'denied' THEN status = 'denied'
    ELSE lead ->> '$.did' IN (${list('asked', 'passed_on', 'no_answer')}) END, 0));
UPDATE approvals SET lead = old_lead WHERE old_lead IS NOT NULL;
ALTER TABLE approvals DROP COLUMN old_lead;
CREATE INDEX ix_approvals_full ON approvals(task_id) WHERE lead IS NOT NULL OR owner_until IS NOT NULL;
`;

/** What a turn costs beside its tokens: how long until its first output, and how much text each tool of MINION gave it, as JSON (`ToolUse`). */
const TURN_COUNTS = `
ALTER TABLE turns ADD COLUMN first_output_at INTEGER;
ALTER TABLE turns ADD COLUMN tool_use TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tool_use));
`;

/** Off for every project that exists: until now only the owner could let such a change land. */
const FRESH_REVIEW = `
ALTER TABLE projects ADD COLUMN fresh_review INTEGER NOT NULL DEFAULT 0 CHECK (fresh_review IN (0,1));
`;

/** Who agreed to a merge, as JSON (`MergeYes`), and the tasks that take one back. Two that do the same would undo each other. */
const TAKEN_BACK = `
ALTER TABLE tasks ADD COLUMN merge_yes TEXT CHECK (merge_yes IS NULL OR json_valid(merge_yes));
ALTER TABLE tasks ADD COLUMN takes_back TEXT REFERENCES tasks(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX ux_tasks_take_back ON tasks(takes_back) WHERE takes_back IS NOT NULL AND state <> 'cancelled';
CREATE INDEX ix_tasks_merged ON tasks(project_id, state_since) WHERE state = 'merged';
CREATE INDEX ix_approvals_decided ON approvals(project_id, decided_at) WHERE lead IS NOT NULL OR unanswered = 1;
`;

const BRANCH_FACTS = `
ALTER TABLE tasks ADD COLUMN conflicts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN facts TEXT CHECK (facts IS NULL OR json_valid(facts));
ALTER TABLE tasks ADD COLUMN conflict TEXT CHECK (conflict IS NULL OR json_valid(conflict));
ALTER TABLE tasks ADD COLUMN bringing TEXT;
`;

/** Nobody counted until now whether a note is used, so each starts as used today. */
const NOTE_LIFE = `
ALTER TABLE notes ADD COLUMN files TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(files));
ALTER TABLE notes ADD COLUMN is_outdated INTEGER NOT NULL DEFAULT 0 CHECK (is_outdated IN (0,1));
ALTER TABLE notes ADD COLUMN used_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notes ADD COLUMN retired_at INTEGER;
UPDATE notes SET used_at = unixepoch() * 1000;
`;

const DURING_A_TURN = `
ALTER TABLE messages ADD COLUMN passed TEXT CHECK (passed IN ('sent','read'));
CREATE TABLE tool_outputs (
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  text TEXT NOT NULL,
  is_cut INTEGER NOT NULL CHECK (is_cut IN (0,1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (turn_id, call_id)
) STRICT;
CREATE INDEX ix_tool_outputs_age ON tool_outputs(created_at);
`;

/** The sheets of its overview are pictures, so that they go wherever pictures go. The file stays while one of them is left. */
const VIDEOS = `
CREATE TABLE videos (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska')),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  created_at INTEGER NOT NULL,
  facts TEXT CHECK (facts IS NULL OR json_valid(facts))
) STRICT;
CREATE INDEX videos_project ON videos (project_id);
ALTER TABLE pictures ADD COLUMN video_id TEXT REFERENCES videos (id) ON DELETE SET NULL;
ALTER TABLE pictures ADD COLUMN moments TEXT CHECK (moments IS NULL OR json_valid(moments));
CREATE INDEX pictures_video ON pictures (video_id) WHERE video_id IS NOT NULL;
`;

/** The board: tasks that are parked, and ended ones the owner doesn't want to see any more. */
const BOARD = `
ALTER TABLE tasks ADD COLUMN backlog INTEGER NOT NULL DEFAULT 0 CHECK (backlog IN (0, 1));
ALTER TABLE tasks ADD COLUMN cleared_at INTEGER;
`;

/** How much runs here for linked computers is one number for all of them, `linkSlots` of the settings. */
const ONE_LINK_LIMIT = `
ALTER TABLE machines DROP COLUMN lend_slots;
`;

/** Where agents work on tasks: for a project, and for one task that differs: 'here' or the id of a helper. NULL = as the project. */
const RUNS_ON = `
ALTER TABLE projects ADD COLUMN runs_on TEXT NOT NULL DEFAULT 'auto' CHECK (runs_on IN (${list('auto', 'here', 'helpers')}));
ALTER TABLE tasks ADD COLUMN runs_on TEXT CHECK (runs_on <> '');
CREATE INDEX ix_tasks_runs_on ON tasks(runs_on) WHERE runs_on IS NOT NULL;
`;

export const migrations: readonly Migration[] = [
  { version: 1, name: 'foundation', sql: FOUNDATION },
  { version: 2, name: 'model per account', sql: MODEL_PER_ACCOUNT },
  { version: 3, name: 'command rules', sql: COMMAND_RULES },
  { version: 4, name: 'closed tasks', sql: CLOSED_TASKS },
  { version: 5, name: 'role conversations', sql: ROLE_CHATS },
  { version: 6, name: 'hierarchy and contacts', sql: HIERARCHY },
  { version: 7, name: 'report tasks', sql: REPORT_TASKS },
  { version: 8, name: 'leaner turns', sql: LEANER_TURNS },
  { version: 9, name: 'review choice', sql: REVIEW_CHOICE },
  { version: 10, name: 'effort per role', sql: EFFORT_PER_ROLE },
  { version: 11, name: 'context use', sql: CONTEXT_USE },
  { version: 12, name: 'pictures', sql: PICTURES },
  { version: 13, name: 'token goals', sql: TOKEN_GOALS },
  { version: 14, name: 'done goals', sql: DONE_GOALS },
  { version: 15, name: 'direct agent', sql: DIRECT_AGENT },
  { version: 16, name: 'approval mode', sql: APPROVAL_MODE },
  { version: 17, name: 'seen by agents', sql: SEEN_BY_AGENTS },
  { version: 18, name: 'question choices', sql: QUESTION_CHOICES },
  { version: 19, name: 'pushes', sql: PUSHES },
  { version: 20, name: 'merge stacks', sql: MERGE_STACKS },
  { version: 21, name: 'turn setup', sql: TURN_SETUP },
  { version: 22, name: 'linked machines', sql: LINKED_MACHINES },
  { version: 23, name: 'requests to the Manager', sql: LEAD_REQUESTS },
  { version: 24, name: 'setbacks', sql: SETBACKS },
  { version: 25, name: 'terms of jobs', sql: JOB_TERMS },
  { version: 26, name: 'to-do lists of agents', sql: AGENT_TODOS },
  { version: 27, name: 'state since', sql: STATE_SINCE },
  { version: 28, name: 'counts of turns', sql: TURN_COUNTS },
  { version: 29, name: 'the Manager in every mode', sql: LEAD_MODES },
  { version: 30, name: 'fresh review', sql: FRESH_REVIEW },
  { version: 31, name: 'taking back a merge', sql: TAKEN_BACK },
  { version: 32, name: 'facts of branches', sql: BRANCH_FACTS },
  { version: 33, name: 'notes that retire', sql: NOTE_LIFE },
  { version: 34, name: 'during a turn', sql: DURING_A_TURN },
  { version: 35, name: 'videos', sql: VIDEOS },
  { version: 36, name: 'backlog and cleared tasks', sql: BOARD },
  { version: 37, name: 'one limit for linked computers', sql: ONE_LINK_LIMIT },
  { version: 38, name: 'where tasks run', sql: RUNS_ON },
];

const checkOrder = (steps: readonly Migration[]): void => {
  steps.forEach((step, index) => {
    if (step.version !== index + 1) throw new Error(`Migration "${step.name}" should have version ${index + 1}, not ${step.version}`);
  });
};

/** Each step and its version row are one transaction, so a crash half way leaves the last complete version. */
export const migrate = (db: Database, steps: readonly Migration[] = migrations): void => {
  checkOrder(steps);
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT');
  const current = db.prepare<[], number>('SELECT coalesce(max(version), 0) FROM schema_version').pluck();

  const found = current.get() ?? 0;
  if (found > steps.length) {
    throw new Error(`This database was written by a newer version of the app (schema ${found}, this one knows ${steps.length})`);
  }

  // Rebuilding a table drops it, which would delete the rows that refer to it. The setting is
  // ignored inside a transaction, hence out here and with a check before each commit instead.
  db.pragma('foreign_keys = OFF');
  try {
    for (const step of steps) {
      db.transaction(() => {
        // Read again under the write lock: another process may have done this step meanwhile.
        if ((current.get() ?? 0) >= step.version) return;
        db.exec(step.sql);
        // Stored events keep the views of their time. Without the epoch the store claims a new one,
        // so every page loads everything again instead of getting old events or keeping old views.
        db.exec("DELETE FROM meta WHERE key = 'epoch'");
        const broken = db.pragma('foreign_key_check') as unknown[];
        if (broken.length > 0) throw new Error(`Migration ${step.version} (${step.name}) leaves ${broken.length} broken references`);
        db.prepare('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)').run(step.version, step.name, Date.now());
      }).immediate();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
};
