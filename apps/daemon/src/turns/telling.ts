import { buildPrompt, takePictures } from '@orc/core';
import { agentRoleOf, type Id, type PassOn, type Reader, type SessionRecord } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitIn, need } from '../emit.ts';
import { describeError } from '../log.ts';
import { videoFactsOf, type Pictures } from '../pictures/pictures.ts';

/** What one running turn can be told. */
export interface TurnTelling {
  /** The agent can be told something from now on. */
  open(passOn: PassOn): void;
  /** Gives it a stored message, or leaves that one waiting for the next turn. */
  tell(messageId: Id): void;
  /** Before the end of the turn is stored. */
  close(): void;
}

/**
 * Not after it has handed something in or asked: it was told to stop then, and what it did next would belong to nothing. And not
 * while a role answers another agent: that one gets the last words of the turn.
 */
const canBeTold = (read: Reader, turnId: Id, { taskId, role }: SessionRecord): boolean => {
  if (read.turnQuestions(turnId).length > 0) return false;
  if (taskId !== null) return read.task(taskId)?.submission?.turnId !== turnId;
  return role === 'lead' || read.turnMessages(turnId).every(({ sender }) => sender === 'owner');
};

/**
 * Passes messages on to an agent at work. Each is noted as given before it is passed on, so that after a crash in between it is
 * either read once or marked as not confirmed, and never given twice without anybody knowing.
 */
export const openTelling = ({ core: { store, clock, log }, pictures, turnId, sessionId }: { core: Core; pictures: Pick<Pictures, 'images' | 'canSeeVideos'>; turnId: Id; sessionId: Id }): TurnTelling => {
  let passOn: PassOn | null = null;
  let isOver = false;
  const hadVideo = store.read.sessionVideos(sessionId).length > 0;
  const waiting: Id[] = [];

  const give = async (to: PassOn, messageId: Id): Promise<void> => {
    const given = store.tx(w => {
      const session = need(w.session(sessionId), 'session');
      const message = w.message(messageId);
      if (isOver || !message || message.deliveredTurn !== null || w.turn(turnId)?.state !== 'running' || !canBeTold(w, turnId, session)) return null;
      const taken = takePictures(sessionId, [], [{ message, pictures: w.pictures([messageId]) }]);
      const canSeeVideos = pictures.canSeeVideos() && w.turn(turnId)?.machineId == null;
      // An agent hears of its tools when a turn starts. Without see_video it would take the overview for all there is, so this waits for the next turn.
      if (canSeeVideos && !hadVideo && taken.messages.some(({ shown }) => shown.videos)) return null;
      const text = buildPrompt({ role: agentRoleOf(session), start: null, recovery: null, messages: taken.messages, videos: videoFactsOf(w, taken.attach), canSeeVideos });
      w.passMessage(messageId, turnId);
      emitIn(w, session, clock(), 'message.delivered', { messageIds: [messageId], turnId, passed: 'sent' });
      return { text, session, taken };
    });
    if (!given) return;
    const { text, session, taken } = given;
    const became = await to({ text, ...(taken.attach.length > 0 && { images: pictures.images(taken.attach) }) });
    // It stays as it is: nobody can say whether the agent has it.
    if (became === 'unknown') return;
    store.tx(w => {
      if (!w.messagePassed(messageId, turnId, became)) return;
      if (became === 'read') w.picturesGiven([...taken.attach, ...taken.lost].map(({ id }) => id), sessionId);
      emitIn(w, session, clock(), 'message.delivered', became === 'read' ? { messageIds: [messageId], turnId, passed: 'read' } : { messageIds: [messageId], turnId: null });
    });
  };
  const tell = (to: PassOn, messageId: Id): void =>
    void give(to, messageId).catch((error: unknown) => log('error', 'A message could not be passed to an agent at work', { turnId, ...describeError(error) }));

  return {
    open: to => {
      passOn = to;
      for (const id of waiting.splice(0)) tell(to, id);
    },
    tell: id => {
      if (passOn) tell(passOn, id);
      else waiting.push(id);
    },
    close: () => {
      isOver = true;
    },
  };
};
