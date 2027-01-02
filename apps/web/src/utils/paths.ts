import type { Id, SessionView } from '@orc/contracts';

/** The conversation with a role that has no task. The page of the project's own chat takes over for whoever answers there. */
const role = (projectId: Id, name: string): string => `/projects/${projectId}/roles/${name}`;
const session = (projectId: Id, sessionId: Id): string => `/projects/${projectId}/sessions/${sessionId}`;
const memory = (projectId: Id): string => `/projects/${projectId}/memory`;
const SHARED_NOTES = '/settings/notes';

/** In an address: the "Needs you" panel opens over the page. */
export const NEEDS_PARAM = 'needs';

/** Addresses inside the app, so a link and its route can't drift apart. */
export const paths = {
  home: '/',
  pair: '/pair',
  settings: '/settings',
  agents: '/settings/agents',
  accounts: '/settings/accounts',
  phoneSettings: '/settings/phone',
  homeNetworkSettings: '/settings/home-network',
  linkedSettings: '/settings/linked-computers',
  computerSettings: '/settings/computer',
  /** Choosing, installing and signing in to agents, on the first start or from a chat that has none. */
  start: '/start',
  newProject: '/projects/new',
  /** What this computer does for others. */
  work: '/work',
  workItem: (machineId: Id, jobId: Id) => `/work/${machineId}/${jobId}`,
  /** The project's own chat: with the Manager, or with the agent that works without the team. */
  lead: (projectId: Id) => `/projects/${projectId}`,
  board: (projectId: Id) => `/projects/${projectId}/board`,
  map: (projectId: Id) => `/projects/${projectId}/map`,
  brain: (projectId: Id) => `/projects/${projectId}/brain`,
  team: (projectId: Id) => `/projects/${projectId}/team`,
  memory,
  /** Where the notes of a project are, or with null those for all projects. */
  notes: (projectId: Id | null) => (projectId === null ? SHARED_NOTES : memory(projectId)),
  projectSettings: (projectId: Id) => `/projects/${projectId}/settings`,
  /** The board with this task open over it, as `useTaskAddress` reads it. */
  task: (projectId: Id, taskId: Id) => `/projects/${projectId}/board?task=${taskId}`,
  /** A page with the "Needs you" panel open. `item` is the key of the entry to go to in it. */
  needsYou: (page: string, item?: string) => `${page}?${NEEDS_PARAM}=${item === undefined ? '1' : encodeURIComponent(item)}`,
  role,
  session,
  /** An open conversation without a task is found by its role, so that the page stays right when a new session follows it. */
  conversation: ({ id, projectId, taskId, role: name, endedAt }: SessionView) => (taskId === null && endedAt === null ? role(projectId, name) : session(projectId, id)),
};

/** Router state after the first start, which must not begin again where somebody goes on without an agent. */
export const STARTED = { hasStarted: true };

export const hasStarted = (state: unknown): boolean => typeof state === 'object' && state !== null && 'hasStarted' in state && state.hasStarted === true;

/** Router state for a link to the first start that should lead back to this address. */
export const backTo = (origin: string) => ({ origin });

export const originOf = (state: unknown): string | null =>
  typeof state === 'object' && state !== null && 'origin' in state && typeof state.origin === 'string' ? state.origin : null;

/** Router state for a link that should put the cursor in the composer. */
export const FOCUS_COMPOSER = { focusComposer: true };

export const wantsComposer = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && 'focusComposer' in state && state.focusComposer === true;

/** Router state for a link to a task that should open with its changes. */
export const SHOW_CHANGES = { showChanges: true };

export const wantsChanges = (state: unknown): boolean => typeof state === 'object' && state !== null && 'showChanges' in state && state.showChanges === true;

/** Router state for a link to the board that should open the form for a new task. */
export const NEW_TASK = { newTask: true };

/** The same, filled in with what waits under this key among the drafts. */
export const filledTask = (draft: string) => ({ ...NEW_TASK, draft });

export const wantsNewTask = (state: unknown): boolean => typeof state === 'object' && state !== null && 'newTask' in state && state.newTask === true;

/** Null where the form should have what the owner typed there last. */
export const filledDraftOf = (state: unknown): string | null =>
  wantsNewTask(state) && 'draft' in (state as object) && typeof (state as { draft: unknown }).draft === 'string' ? (state as { draft: string }).draft : null;
