import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import {
  type EventMap,
  type EventType,
  type NewAccount,
  type NewHold,
  type NewMessage,
  type Note,
  type NewProject,
  type NewSession,
  type NewTask,
  type OrcError,
  type Store,
  type TaskCore,
  type TaskState,
  type Writer,
} from '@orc/contracts';
import { openStore } from '../index.ts';

export const SHA = 'a'.repeat(40);
export const SHA2 = 'b'.repeat(40);
export const NOW = Date.UTC(2026, 11, 29, 12);
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

const cleanUp: (() => void)[] = [];
afterEach(() => {
  for (const step of cleanUp.splice(0).reverse()) step();
});

export const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'orc-db-'));
  cleanUp.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
};
export const open = (path = join(tempDir(), 'test.db'), options?: Parameters<typeof openStore>[1]): Store => {
  const store = openStore(path, options);
  cleanUp.push(() => store.close());
  return store;
};

export const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as OrcError).code ?? `not an OrcError: ${String(error)}`;
  }
  return 'no error';
};

let counter = 0;
const next = (): number => ++counter;

export const newProject = (id = 'p1', more: Partial<NewProject> = {}): NewProject => ({
  id,
  name: id,
  rootPath: `C:/code/${id}`,
  baseBranch: 'main',
  config: { found: false, gates: [], hash: null, error: null },
  createdAt: NOW,
  ...more,
});
export const newAccount = (id = 'a1', more: Partial<NewAccount> = {}): NewAccount => ({
  id,
  alias: id,
  provider: 'claude',
  auth: 'subscription',
  homeDir: `C:/homes/${id}`,
  sandbox: 'not_applicable',
  createdAt: NOW,
  ...more,
});
export const newTask = (id: string, more: Partial<NewTask> = {}): NewTask => ({
  id,
  projectId: 'p1',
  role: 'coder',
  title: `Task ${id}`,
  brief: 'Do it',
  acceptance: 'It works',
  createdAt: NOW,
  ...more,
});
export const newSession = (id: string, taskId: string | null, more: Partial<NewSession> = {}): NewSession => ({
  id,
  projectId: 'p1',
  taskId,
  role: taskId === null ? 'lead' : 'coder',
  accountId: 'a1',
  title: id,
  createdAt: NOW,
  ...more,
});
export const newMessage = (id: string, more: Partial<NewMessage> = {}): NewMessage => ({
  id,
  idempotencyKey: `key-${id}`,
  projectId: 'p1',
  taskId: null,
  sessionId: null,
  sender: 'owner',
  recipient: 'lead',
  body: `Body of ${id}`,
  badge: null,
  source: null,
  wakes: true,
  createdAt: NOW,
  ...more,
});
export const newHold = (id: string, more: Partial<NewHold> = {}): NewHold => ({
  id,
  projectId: 'p1',
  taskId: null,
  questionId: null,
  kind: 'owner_paused',
  createdBy: 'owner',
  reason: 'Wait',
  expiresAt: null,
  createdAt: NOW,
  ...more,
});

export const newNote = (id: string, more: Partial<Note> = {}): Note => ({
  id,
  projectId: 'p1',
  text: `Text of ${id}`,
  author: { by: 'owner' },
  pinned: false,
  approved: true,
  files: [],
  isOutdated: false,
  usedAt: NOW,
  retiredAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...more,
});

/** A project `p1` with a `coder` role on account `a1`. */
export const seed = (store: Store): void =>
  store.tx(w => {
    w.createProject(newProject());
    w.createAccount(newAccount());
    w.updateAccount('a1', { status: 'ready' });
    w.saveRole('p1', 'coder', { title: 'Coder', access: 'write', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null }] });
  });
export const seeded = (): Store => {
  const store = open();
  seed(store);
  return store;
};

export const core = (state: TaskState, more: Partial<TaskCore> = {}): TaskCore => ({
  state,
  correctivePasses: 0,
  conflicts: 0,
  errorCount: 0,
  nudges: 0,
  interruptions: 0,
  mergeRecorded: false,
  ...more,
});
export const move = (w: Writer, id: string, state: TaskState, at = NOW): void =>
  w.applyTransition(id, w.task(id)?.state ?? 'ready', core(state), at);

export const startTurn = (w: Writer, id: string, sessionId: string, messageIds: string[] = [], startedAt = NOW): void =>
  w.startTurn({ id, sessionId, prompt: 'Go', startedAt, messageIds });

export const emit = <K extends EventType>(w: Writer, type: K, payload: EventMap[K], sessionId: string | null = null, at = NOW + next()): number =>
  w.emit({ type, payload, at, projectId: 'p1', sessionId });

/** Stores a message together with its event, as the daemon does. */
export const say = (w: Writer, id: string, more: Partial<NewMessage> = {}): number => {
  const { message } = w.createMessage(newMessage(id, more));
  return emit(w, 'message.created', { message }, message.sessionId);
};
/** Starts a turn together with its event. */
export const begin = (w: Writer, id: string, sessionId: string, messageIds: string[] = []): number => {
  startTurn(w, id, sessionId, messageIds);
  const session = w.session(sessionId);
  return emit(w, 'turn.started', { turnId: id, sessionId, taskId: session?.taskId ?? null, accountId: 'a1', messageIds }, sessionId);
};
export const text = (w: Writer, sessionId: string, turnId: string, block: string, body: string, final = false): number =>
  emit(w, 'turn.text', { turnId, block, text: body, final }, sessionId);

