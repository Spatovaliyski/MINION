import { pictureUrl, UPLOAD_TIMEOUT_MS, type AgentAddress, type Continuation, type Id, type MessageView, type NewVideo, type ToolOutput } from '@orc/contracts';
import { HttpClient } from 'utils/http';

export class SessionsService extends HttpClient {
  /** Safe to repeat with the same `idempotencyKey`: the daemon answers with the first message. */
  send(projectId: Id, message: SessionsService.Outgoing): Promise<MessageView> {
    return this.call('sendMessage', { params: { id: projectId }, body: message }, (message.pictures ?? message.video) && { timeoutMs: UPLOAD_TIMEOUT_MS });
  }

  /** Changes a message that waits. Safe to repeat: it says what the message is from now on. */
  edit(projectId: Id, messageId: Id, change: SessionsService.Change): Promise<MessageView> {
    return this.call('editMessage', { params: { id: projectId, messageId }, body: change }, (change.pictures ?? change.video) && { timeoutMs: UPLOAD_TIMEOUT_MS });
  }

  /** The file of a picture that was sent. */
  picture(id: Id): Promise<Blob> {
    return this.file(pictureUrl(id));
  }

  /** The end of what a step printed. */
  toolOutput(turnId: Id, callId: string): Promise<ToolOutput> {
    return this.call('toolOutput', { params: { id: turnId, callId } });
  }

  /** Stops the running turn and keeps it stopped until the owner writes, resumes or releases it. */
  async interrupt(sessionId: Id): Promise<void> {
    await this.call('interruptSession', { params: { id: sessionId } });
  }

  /** Whether the owner can go on with an ended session. */
  continuation(projectId: Id, sessionId: Id): Promise<Continuation> {
    return this.call('continuation', { params: { id: projectId, sessionId } });
  }

  /** Archiving also ends the session. */
  async setArchived(sessionId: Id, archived: boolean): Promise<void> {
    await this.call('updateSession', { params: { id: sessionId }, body: { archived } });
  }
}

export namespace SessionsService {
  /** now: read after the agent's current step. queue: when its current turn ends. interrupt: stops that turn first. */
  export type Mode = 'now' | 'queue' | 'interrupt';
  /** `keepPictures`: those of the message that stay. `pictures`: new ones, each file in base64. */
  export type Change = { body: string; keepPictures: Id[]; pictures?: string[]; video?: NewVideo };
  /** An ended chat to go on with, itself or as a new one with its summary. */
  export type GoOn = { sessionId: Id; as: 'same' | 'summary' };
  export type Outgoing = { idempotencyKey: string; to: AgentAddress; body: string; mode: Mode; pictures?: string[]; video?: NewVideo; goOn?: GoOn };
}
