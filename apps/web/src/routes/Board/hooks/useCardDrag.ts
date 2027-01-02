import type { Id, TaskView } from '@orc/contracts';
import * as React from 'react';
import { isParked } from 'utils/taskStatus';
import type { Column } from '../board';

/** Between which columns the owner can drag a card. All others follow from what happens to the task. */
const TARGETS: Partial<Record<Column, Column>> = { backlog: 'waiting', waiting: 'backlog' };

/** Dragging a card into the backlog or out of it. The card's menu does the same without a mouse. */
export function useCardDrag(onMove: (taskId: Id, toBacklog: boolean) => void) {
  const [dragged, setDragged] = React.useState<{ id: Id; from: Column } | null>(null);
  const target = dragged ? TARGETS[dragged.from] : undefined;

  return {
    /** Where the card can be dropped now. */
    target,
    /** For a card in this column. Null for one that stays where it is. */
    cardProps: (task: TaskView, column: Column) =>
      TARGETS[column] === undefined
        ? null
        : {
            draggable: true,
            onDragStart: (event: React.DragEvent) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', task.title);
              // A page that changes at once ends the drag in Chromium, and this can bring an empty backlog.
              window.setTimeout(() => setDragged({ id: task.id, from: isParked(task) ? 'backlog' : 'waiting' }));
            },
            // Later, because one that ends at once would otherwise be taken for one that begins.
            onDragEnd: () => window.setTimeout(() => setDragged(null)),
          },
    /** For the column. Undefined while nothing can be dropped there. */
    dropProps: (column: Column) =>
      dragged === null || target !== column
        ? undefined
        : {
            onDragOver: (event: React.DragEvent) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            },
            onDrop: (event: React.DragEvent) => {
              event.preventDefault();
              setDragged(null);
              onMove(dragged.id, column === 'backlog');
            },
          },
  };
}
