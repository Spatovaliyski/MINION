import type { Id, TaskFill } from '@orc/contracts';
import { useDraftStore } from 'hooks/useDraft';
import { useNavigate } from 'react-router';
import { filledTask, paths } from 'utils/paths';

/**
 * Opens the form for a new task on the board, filled in. Nothing starts before the owner sends it.
 * The text has a draft of its own, so what they were writing for another task stays as it is.
 */
export function useFilledTask(projectId: Id): (fill: TaskFill & { role?: string }) => void {
  const drafts = useDraftStore();
  const navigate = useNavigate();

  return fill => {
    // By its text: opened again with the same one, the form still has what the owner changed in it.
    const key = `new-task:${projectId}:${fill.brief}`;
    if (drafts.text(`${key}:brief`) === '') {
      drafts.setText(`${key}:title`, fill.title);
      drafts.setText(`${key}:brief`, fill.brief);
      drafts.setText(`${key}:acceptance`, fill.acceptance);
      drafts.setText(`${key}:role`, fill.role ?? '');
    }
    void navigate(paths.board(projectId), { state: filledTask(key) });
  };
}
