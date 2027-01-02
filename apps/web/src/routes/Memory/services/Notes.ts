import type { Id, Note, TaskDetail } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** Writes what the team remembers. Reading is live, see `useNotes`. */
export class NotesService extends HttpClient {
  /** `projectId` null: for all projects. */
  create(note: NotesService.NewNote): Promise<Note> {
    return this.call('createNote', { body: note });
  }

  async update(id: Id, change: NotesService.Change): Promise<void> {
    await this.call('updateNote', { params: { id }, body: change });
  }

  async remove(id: Id): Promise<void> {
    await this.call('deleteNote', { params: { id } });
  }

  /** The task a note came from. */
  task(id: Id): Promise<TaskDetail> {
    return this.call('getTask', { params: { id } });
  }
}

export namespace NotesService {
  export type NewNote = { projectId: Id | null; text: string; pinned: boolean };
  export type Change = { text?: string; pinned?: boolean; approved?: true; retired?: false };
}
