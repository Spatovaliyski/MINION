import {
  isOwnersRole,
  type EventMap,
  type Id,
  type MessageView,
  type Note,
  type Overview,
  type ProjectSnapshot,
  type ProjectView,
  type QuestionView,
  type SessionView,
  type StoredEvent,
  type TaskView,
} from '@orc/contracts';
import { isLeadSession } from './roleChats';
import { isOver } from './taskStatus';

/** A snapshot without its position, which the store keeps beside it. */
export type OverviewData = Omit<Overview, 'seq' | 'epoch'>;

export type ProjectData = Omit<ProjectSnapshot, 'seq' | 'epoch'> & {
  /**
   * Messages a turn has read lately. Kept because a message returns to the inbox when its
   * turn doesn't end ok, and the event for that carries only the id.
   */
  delivered: MessageView[];
};

/** The notes of one project together with those for all projects, or only the latter. */
export type NotesData = Note[];

type Views = Pick<OverviewData, 'sessions' | 'tasks' | 'holds' | 'approvals' | 'questions'>;

/** What a snapshot holds of each view, as described at its schema in the contracts. */
interface Scope {
  hasProject: (projectId: Id) => boolean;
  keepsTask: (task: TaskView) => boolean;
  keepsSession: (session: SessionView) => boolean;
  keepsQuestion: (question: QuestionView) => boolean;
}

// More than one turn ever reads at once, so a returned message is always still here.
const MAX_DELIVERED = 50;

type Row = { id: Id };

const remove = <T extends Row>(list: T[], id: Id): T[] => (list.some(row => row.id === id) ? list.filter(row => row.id !== id) : list);

/** Replaces the row in place or adds it; removes it when it no longer belongs in the list. */
const put = <T extends Row>(list: T[], row: T, keep = true): T[] => {
  if (!keep) return remove(list, row.id);
  return list.some(old => old.id === row.id) ? list.map(old => (old.id === row.id ? row : old)) : [...list, row];
};

const patch = <T extends Row>(list: T[], id: Id, change: (row: T) => Partial<T>): T[] =>
  list.some(row => row.id === id) ? list.map(row => (row.id === id ? { ...row, ...change(row) } : row)) : list;

/** Keeps the object when nothing in it changed, so readers don't render for other events. */
const assign = <S extends object>(state: S, change: Partial<S>): S =>
  (Object.keys(change) as (keyof S)[]).every(key => change[key] === state[key]) ? state : { ...state, ...change };

/** The views that the overview and a project's snapshot have in common. */
const applyShared = <S extends Views>(state: S, event: StoredEvent, scope: Scope): S => {
  const set = (change: Partial<Views>) => assign(state, change as Partial<S>);

  switch (event.type) {
    case 'task.created':
    case 'task.updated':
    case 'task.state': {
      const { task } = event.payload;
      return scope.hasProject(task.projectId) ? set({ tasks: put(state.tasks, task, scope.keepsTask(task)) }) : state;
    }
    case 'task.wait': {
      const { taskId, reasons, until } = event.payload;
      return set({ tasks: patch(state.tasks, taskId, () => ({ wait: reasons, waitUntil: until })) });
    }
    case 'task.progress': {
      const { taskId, text } = event.payload;
      return set({ tasks: patch(state.tasks, taskId, () => ({ progressNote: text })) });
    }
    case 'session.created':
    case 'session.updated': {
      const { session } = event.payload;
      return scope.hasProject(session.projectId) ? set({ sessions: put(state.sessions, session, scope.keepsSession(session)) }) : state;
    }
    case 'turn.started': {
      const { turnId, sessionId, setup } = event.payload;
      return set({ sessions: patch(state.sessions, sessionId, () => ({ runningTurn: { id: turnId, startedAt: event.at }, setup })) });
    }
    case 'turn.ended': {
      const { turnId, sessionId } = event.payload;
      return set({
        sessions: patch(state.sessions, sessionId, ({ runningTurn }) => ({ runningTurn: runningTurn?.id === turnId ? null : runningTurn })),
      });
    }
    case 'hold.created': {
      const { hold } = event.payload;
      return scope.hasProject(hold.projectId) ? set({ holds: put(state.holds, hold) }) : state;
    }
    case 'hold.released':
      return set({ holds: remove(state.holds, event.payload.holdId) });
    case 'approval.created': {
      const { approval } = event.payload;
      if (!scope.hasProject(approval.projectId)) return state;
      return set({ approvals: put(state.approvals, approval, approval.status === 'pending') });
    }
    case 'approval.resolved':
      return set({ approvals: remove(state.approvals, event.payload.approvalId) });
    case 'question.created':
    case 'question.answered': {
      const { question } = event.payload;
      if (!scope.hasProject(question.projectId)) return state;
      return set({ questions: put(state.questions, question, question.answer === null && scope.keepsQuestion(question)) });
    }
    default:
      return state;
  }
};

/** A role can get another boss, and no event of its own follows for each of its tasks. */
const withRoles = (tasks: TaskView[], { projectId, roles }: EventMap['roles.updated']): TaskView[] =>
  tasks.map(task => (task.projectId === projectId ? { ...task, reportsToOwner: isOwnersRole(roles.find(({ name }) => name === task.role)) } : task));

const isOpenTask = (task: TaskView) => !isOver(task);

/** The change that a pause or wait of a conversation makes to its project, which no `project.updated` follows. */
const chatChange = (event: StoredEvent, { roleChats }: ProjectView): Partial<ProjectView> => {
  switch (event.type) {
    case 'lead.paused':
      return { leadPausedReason: event.payload.reason };
    case 'lead.resumed':
      return { leadPausedReason: null };
    case 'lead.wait':
      return { leadWait: event.payload.reasons };
    case 'role.chat': {
      const { chat } = event.payload;
      const others = roleChats.filter(({ role }) => role !== chat.role);
      // Only those that stand still are listed, as in a snapshot.
      return { roleChats: chat.pausedReason === null && chat.wait.length === 0 ? others : [...others, chat] };
    }
    default:
      return {};
  }
};

/** The next overview: all projects and accounts, and what is open in them. */
export const reduceOverview = (state: OverviewData, event: StoredEvent): OverviewData => {
  switch (event.type) {
    case 'project.created':
    case 'project.updated':
      return { ...state, projects: put(state.projects, event.payload.project) };
    case 'project.removed': {
      const others = <T extends { projectId: Id }>(list: T[]) => list.filter(row => row.projectId !== event.payload.projectId);
      return {
        ...state,
        projects: remove(state.projects, event.payload.projectId),
        sessions: others(state.sessions),
        tasks: others(state.tasks),
        holds: others(state.holds),
        approvals: others(state.approvals),
        questions: others(state.questions),
        gateRuns: state.gateRuns.filter(run => !state.tasks.some(task => task.id === run.taskId && task.projectId === event.payload.projectId)),
      };
    }
    case 'lead.paused':
    case 'lead.resumed':
    case 'lead.wait':
    case 'role.chat':
      return assign(state, { projects: patch(state.projects, event.payload.projectId, project => chatChange(event, project)) });
    case 'roles.updated':
      return { ...state, tasks: withRoles(state.tasks, event.payload) };
    case 'account.updated':
      return { ...state, accounts: put(state.accounts, event.payload.account) };
    case 'account.removed':
      return assign(state, { accounts: remove(state.accounts, event.payload.accountId) });
    case 'quota.updated': {
      const { accountId, readings, limitedUntil } = event.payload;
      return assign(state, { accounts: patch(state.accounts, accountId, () => ({ readings, limitedUntil })) });
    }
    case 'gate.started':
    case 'gate.finished': {
      const { run } = event.payload;
      return assign(state, { gateRuns: put(state.gateRuns, run, run.status === 'running') });
    }
    default:
      return applyShared(state, event, {
        hasProject: () => true,
        keepsTask: isOpenTask,
        keepsSession: session => session.endedAt === null,
        keepsQuestion: question => question.audience === 'owner',
      });
  }
};

/** Pinned first, then newest, as the daemon lists them. */
const byRank = (a: Note, b: Note) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt;

/** The next list of notes. `projectId` null: the list for all projects. */
export const reduceNotes = (state: NotesData, projectId: Id | null, event: StoredEvent): NotesData => {
  switch (event.type) {
    case 'note.saved': {
      const { note } = event.payload;
      const belongs = note.projectId === null || note.projectId === projectId;
      return belongs ? [...put(state, note)].sort(byRank) : remove(state, note.id);
    }
    case 'note.deleted':
      return remove(state, event.payload.noteId);
    default:
      return state;
  }
};

/** The next state of one project's snapshot. */
export const reduceProject = (state: ProjectData, event: StoredEvent): ProjectData => {
  const { id } = state.project;

  switch (event.type) {
    case 'project.updated':
      return event.payload.project.id === id ? { ...state, project: event.payload.project } : state;
    case 'lead.paused':
    case 'lead.resumed':
    case 'lead.wait':
    case 'role.chat':
      return event.payload.projectId === id ? { ...state, project: { ...state.project, ...chatChange(event, state.project) } } : state;
    case 'roles.updated':
      return event.payload.projectId === id ? { ...state, roles: event.payload.roles, direct: event.payload.direct, tasks: withRoles(state.tasks, event.payload) } : state;
    case 'rules.updated':
      return event.payload.projectId === id ? { ...state, rules: event.payload.rules } : state;
    case 'brain.updated':
      return event.payload.projectId === id ? { ...state, brain: event.payload.status } : state;
    case 'gate.started':
    case 'gate.finished': {
      const { run } = event.payload;
      const task = state.tasks.find(row => row.id === run.taskId);
      const isCurrent = task !== undefined && (run.sha === task.headSha || run.sha === task.mergeSha || run.sha === task.stackSha);
      return assign(state, { gateRuns: put(state.gateRuns, run, isCurrent) });
    }
    case 'message.created': {
      const { message } = event.payload;
      const isQueued = message.projectId === id && message.recipient !== 'owner' && message.deliveredTurn === null;
      return isQueued ? { ...state, queuedMessages: put(state.queuedMessages, message) } : state;
    }
    case 'message.updated': {
      const { message } = event.payload;
      const change = (list: readonly MessageView[]) => list.map(row => (row.id === message.id ? message : row));
      return state.queuedMessages.some(row => row.id === message.id) ? { ...state, queuedMessages: change(state.queuedMessages) } : state;
    }
    case 'message.delivered': {
      const { messageIds, turnId, passed = null } = event.payload;
      const from = turnId === null ? state.delivered : state.queuedMessages;
      const moved = from.filter(message => messageIds.includes(message.id)).map(message => ({ ...message, deliveredTurn: turnId, passed, isEditable: false }));
      if (moved.length === 0) return state;
      const rest = from.filter(message => !messageIds.includes(message.id));
      return turnId === null
        ? { ...state, delivered: rest, queuedMessages: [...state.queuedMessages, ...moved].sort((a, b) => a.createdAt - b.createdAt) }
        : { ...state, queuedMessages: rest, delivered: [...state.delivered, ...moved].slice(-MAX_DELIVERED) };
    }
    default: {
      const next = applyShared(state, event, {
        hasProject: projectId => projectId === id,
        keepsTask: () => true,
        keepsSession: session => session.archivedAt === null,
        keepsQuestion: () => true,
      });
      if (next.tasks !== state.tasks) {
        // Runs on an earlier commit say nothing about the current one.
        const shas = new Set(next.tasks.flatMap(task => [task.headSha, task.mergeSha, task.stackSha]));
        return { ...next, gateRuns: next.gateRuns.filter(run => shas.has(run.sha)) };
      }
      if (next.sessions !== state.sessions) {
        return { ...next, leadSessionId: next.sessions.findLast(session => isLeadSession(session, id))?.id ?? null };
      }
      return next;
    }
  }
};
