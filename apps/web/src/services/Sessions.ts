import { UPLOAD_TIMEOUT_MS, type AgentAddress, type Id, type MessageView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

export class SessionsService extends HttpClient {
  /** Safe to repeat with the same `idempotencyKey`: the daemon answers with the first message. */
  send(projectId: Id, message: SessionsService.Outgoing): Promise<MessageView> {
    return this.call('sendMessage', { params: { id: projectId }, body: message }, message.pictures && { timeoutMs: UPLOAD_TIMEOUT_MS });
  }

  /** Stops the running turn and keeps it stopped until the owner writes, resumes or releases it. */
  async interrupt(sessionId: Id): Promise<void> {
    await this.call('interruptSession', { params: { id: sessionId } });
  }

  /** Archiving also ends the session. */
  async setArchived(sessionId: Id, archived: boolean): Promise<void> {
    await this.call('updateSession', { params: { id: sessionId }, body: { archived } });
  }
}

export namespace SessionsService {
  /** queue: read when the current turn ends. interrupt: stops the current turn first. */
  export type Mode = 'queue' | 'interrupt';
  export type Outgoing = { idempotencyKey: string; to: AgentAddress; body: string; mode: Mode; pictures?: string[] };
}
