import { LEAD_ROLE, type Id, type Ms, type Reader, type WaitReason, type Writer } from '@orc/contracts';
import { need } from '../emit.ts';

/** A conversation without a task: the Manager's, or the one with another role of the project. */
export interface Chat {
  projectId: Id;
  role: string;
}

export interface ChatState {
  pausedReason: string | null;
  /** Back-off after an overload. */
  notBefore: Ms | null;
  /** Since the owner, a task or a resume last moved anything. */
  turnsInARow: number;
  /** Only the Manager asks others, and reads their answers in turns that `turnsInARow` leaves out. */
  answersInARow: number;
}

// The Manager's state is part of its project and has events of its own, which the pages know as
// such. Everything else about a conversation is the same for all roles, so only this file differs.

const isLead = ({ role }: Chat): boolean => role === LEAD_ROLE;

export const chatState = (read: Reader, chat: Chat): ChatState => {
  if (!isLead(chat)) return { ...read.roleChat(chat.projectId, chat.role), answersInARow: 0 };
  const { leadPausedReason: pausedReason, leadNotBefore: notBefore } = need(read.project(chat.projectId), 'project');
  return { pausedReason, notBefore, turnsInARow: read.leadTurnsInARow(chat.projectId), answersInARow: read.roleAnswersInARow(chat.projectId) };
};

/** As people call it, at the start of a sentence. */
export const chatName = (read: Reader, chat: Chat): string => (isLead(chat) ? 'The Manager' : (read.role(chat.projectId, chat.role)?.title ?? chat.role));

const emitChat = (w: Writer, chat: Chat, at: Ms): void => {
  const { projectId, role } = chat;
  const { pausedReason, wait } = w.roleChat(projectId, role);
  w.emit({ type: 'role.chat', payload: { projectId, chat: { role, title: chatName(w, chat), pausedReason, wait } }, projectId, at });
};

export const pauseChat = (w: Writer, chat: Chat, reason: string, at: Ms): void => {
  const { projectId, role } = chat;
  if (isLead(chat)) {
    w.updateProject(projectId, { leadPausedReason: reason });
    w.emit({ type: 'lead.paused', payload: { projectId, reason }, projectId, at });
    return;
  }
  w.updateRoleChat(projectId, role, { pausedReason: reason });
  emitChat(w, chat, at);
};

export const resumeChat = (w: Writer, chat: Chat, at: Ms): void => {
  const { projectId, role } = chat;
  if (chatState(w, chat).pausedReason === null) return;
  if (isLead(chat)) {
    w.updateProject(projectId, { leadPausedReason: null });
    w.emit({ type: 'lead.resumed', payload: { projectId }, projectId, at });
    return;
  }
  w.updateRoleChat(projectId, role, { pausedReason: null });
  emitChat(w, chat, at);
};

export const setChatWait = (w: Writer, chat: Chat, reasons: WaitReason[], until: Ms | null, at: Ms): void => {
  const { projectId, role } = chat;
  if (isLead(chat)) {
    if (w.setLeadWait(projectId, reasons)) w.emit({ type: 'lead.wait', payload: { projectId, reasons, until }, projectId, at });
    return;
  }
  if (w.setRoleWait(projectId, role, reasons)) emitChat(w, chat, at);
};

export const setChatNotBefore = (w: Writer, chat: Chat, notBefore: Ms | null): void => {
  if (isLead(chat)) w.updateProject(chat.projectId, { leadNotBefore: notBefore });
  else w.updateRoleChat(chat.projectId, chat.role, { notBefore });
};
