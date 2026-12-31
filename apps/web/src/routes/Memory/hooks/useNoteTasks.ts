import type { Id } from '@orc/contracts';
import * as React from 'react';
import { NotesService } from '../services/Notes';

export type NoteTask = { title: string; sessionId: Id | null };

/**
 * Title and latest session of the tasks that notes came from, by task id. Fails soft: a
 * note whose task can't be read just has no link.
 */
export const useNoteTasks: (taskIds: readonly Id[]) => Readonly<Record<Id, NoteTask>> = taskIds => {
  const [service] = React.useState(() => new NotesService());
  const [tasks, setTasks] = React.useState<Record<Id, NoteTask>>({});
  const asked = React.useRef(new Set<Id>());
  const key = [...new Set(taskIds)].sort().join(' ');

  React.useEffect(() => {
    for (const id of key.split(' ').filter(taskId => taskId !== '' && !asked.current.has(taskId))) {
      asked.current.add(id);
      service.task(id).then(
        ({ task, sessions }) => {
          const latest = [...sessions].sort((a, b) => b.createdAt - a.createdAt)[0];
          setTasks(current => ({ ...current, [id]: { title: task.title, sessionId: latest?.id ?? null } }));
        },
        () => {},
      );
    }
  }, [service, key]);

  return tasks;
};
