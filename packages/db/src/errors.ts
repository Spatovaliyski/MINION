import Database from 'better-sqlite3';
import { OrcError } from '@orc/contracts';

/** SQLite names the columns of the rule that was broken. Shown to the owner and to agents. */
const DUPLICATES: Record<string, string> = {
  'projects.name': 'There is already a project with this name',
  'projects.root_path': 'This folder has already been added',
  'accounts.alias': 'There is already an account with this name',
  'accounts.home_dir': 'Another account already uses this folder',
  'accounts.provider, accounts.auth, accounts.identity': 'This login has already been added',
  'accounts.provider': 'Another sign-in is running for this provider',
  'sessions.project_id': 'The Manager already has an open session',
  'sessions.project_id, sessions.role': 'This role already has an open conversation',
  'sessions.task_id': 'This task already has an open session',
  'turns.session_id': 'This session already has a running turn',
  'machines.id': 'This computer is already linked',
  'machines.pin': 'This computer is already linked',
  'remote_jobs.task_id': 'Another computer already works on this task',
  'handovers.project_id': 'This project is already moving to another computer',
};

/** The rules live in the schema, where no code path can miss them. This gives them their codes. */
export const asOrcError = (error: unknown): unknown => {
  if (!(error instanceof Database.SqliteError)) return error;
  switch (error.code) {
    case 'SQLITE_CONSTRAINT_UNIQUE':
    case 'SQLITE_CONSTRAINT_PRIMARYKEY': {
      const columns = error.message.replace(/^UNIQUE constraint failed: /, '');
      return new OrcError('conflict', DUPLICATES[columns] ?? 'This already exists', { columns });
    }
    case 'SQLITE_CONSTRAINT_FOREIGNKEY':
      return new OrcError('not_found', 'Something this refers to does not exist');
    case 'SQLITE_CONSTRAINT_CHECK':
      return new OrcError('rule_broken', 'A rule of the database forbids this', { rule: error.message });
    default:
      return error;
  }
};
