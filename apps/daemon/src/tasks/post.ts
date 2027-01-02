import { isEditable, LEAD_ROLE, roleOf, taskIdOf, type Id, type MessageBadge, type MessageRecord, type MessageView, type Ms, type PictureView, type Reader, type Recipient, type Sender, type Writer } from '@orc/contracts';
import { emitProject } from '../emit.ts';

export interface Letter {
  /** Made from the cause, so that the same cause never posts twice. */
  key: string;
  projectId: Id;
  /** The task it is about, whoever gets it. */
  taskId: Id | null;
  /** Of the agent that wrote it. Left out: the open session of whoever gets it. */
  sessionId?: Id | null;
  sender: Sender;
  recipient: Recipient;
  body: string;
  /** Their files are written already. */
  pictures?: PictureView[];
  badge?: MessageBadge;
  source?: MessageView['source'];
  /** False: it waits for the next turn instead of causing one. */
  wakes: boolean;
}

/** Where somebody is now. Null while nobody is there. */
export const openSession = (read: Reader, projectId: Id, recipient: Recipient): Id | null => {
  const taskId = taskIdOf(recipient);
  const role = recipient === 'lead' ? LEAD_ROLE : roleOf(recipient);
  const session = role !== null ? read.openRoleSession(projectId, role) : taskId === null ? null : read.openTaskSession(taskId);
  return session?.id ?? null;
};

export const messageViewOf = (message: MessageRecord): MessageView => {
  const { idempotencyKey: _key, wakes: _wakes, attempts: _attempts, ...view } = message;
  return { ...view, ...(isEditable(message) && { isEditable: true }) };
};

/** Stores a message and says so. A repeated key returns the first one and changes nothing. */
export const post = (w: Writer, newId: () => Id, letter: Letter, at: Ms): { message: MessageView; created: boolean } => {
  const { key, sessionId, badge = null, source = null, ...rest } = letter;
  // Nothing else can begin a goal.
  const goal = (): Id | null | undefined => (letter.sender === 'owner' && letter.recipient === 'lead' ? w.projectView(letter.projectId)?.goalId : null);
  const before = goal();
  const { message, created } = w.createMessage({
    ...rest,
    id: newId(),
    idempotencyKey: key,
    sessionId: sessionId ?? openSession(w, letter.projectId, letter.recipient),
    badge,
    source,
    createdAt: at,
  });
  const view = messageViewOf(message);
  if (created) w.emit({ type: 'message.created', payload: { message: view }, projectId: view.projectId, sessionId: view.sessionId, at });
  // The pages show the plan of the goal.
  if (goal() !== before) emitProject(w, letter.projectId, at);
  return { message: view, created };
};
