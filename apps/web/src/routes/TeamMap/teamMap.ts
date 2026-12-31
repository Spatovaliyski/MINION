import { LEAD_ROLE, type AccountView, type Role, type SessionView, type TaskState, type TaskView } from '@orc/contracts';

/** What happens now stands above what is still to come. */
const RANK: Record<TaskState, number> = { needs_owner: 0, running: 1, verifying: 2, merging: 2, review: 3, ready: 4, merged: 5, accepted: 5, closed: 5, cancelled: 5 };

export interface Seat {
  role: Role;
  /** The open tasks of the role. */
  tasks: TaskView[];
  account: AccountView | undefined;
  isWorking: boolean;
}

/** Everybody in the team except the Manager, with what they are busy with. */
export const seatsOf = (roles: readonly Role[], tasks: readonly TaskView[], sessions: readonly SessionView[], accounts: readonly AccountView[]): Seat[] =>
  roles
    .filter(role => role.name !== LEAD_ROLE)
    .map(role => {
      const open = tasks
        .filter(task => task.role === role.name && RANK[task.state] < RANK.merged)
        .sort((a, b) => RANK[a.state] - RANK[b.state] || b.priority - a.priority || a.createdAt - b.createdAt);
      const running = open.filter(task => task.state === 'running');
      const session = sessions.find(row => row.id === running[0]?.sessionId);
      const first = [...role.bindings].sort((a, b) => a.rank - b.rank)[0];
      return {
        role,
        tasks: open,
        account: accounts.find(account => account.id === (session?.accountId ?? first?.accountId)),
        isWorking: running.length > 0,
      };
    });
