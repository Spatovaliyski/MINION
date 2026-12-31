import type { Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { NotesService } from '../services/Notes';

/**
 * Changes notes. The list itself follows through the event stream. Each call resolves false
 * when it failed, after telling the user.
 */
export const useNoteActions: () => {
  busy: boolean;
  create: (note: NotesService.NewNote) => Promise<boolean>;
  update: (id: Id, change: NotesService.Change) => Promise<boolean>;
  remove: (id: Id) => Promise<boolean>;
} = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new NotesService());

  return {
    busy,
    create: async note => (await run(() => service.create(note))) !== null,
    update: async (id, change) => (await run(() => service.update(id, change))) !== null,
    remove: async id => (await run(() => service.remove(id))) !== null,
  };
};
