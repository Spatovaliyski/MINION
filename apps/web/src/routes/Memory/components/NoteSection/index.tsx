import type { Id, Note } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Group } from 'components/Group';
import { Button } from 'components/ui/Button';
import { NotebookText } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { NoteTask } from '../../hooks/useNoteTasks';
import type { NotesService } from '../../services/Notes';
import { NoteItem } from '../NoteItem';
import cssClasses from './NoteSection.scss';

/** One group of notes: those that wait, or those that count. */
export function NoteSection({ title, description, actions, emptyText, notes, tasks, busy, picking, onChange, onDelete, undo, undoRef }: NoteSection.Props) {
  const { t } = useTranslation();

  return (
    <Group {...(title !== undefined && { title })} description={description} actions={actions}>
      {undo && (
        <div className={cssClasses.deleted} role="status">
          <span>{t('memory.deleted')}</span>
          <Button ref={undoRef} size="sm" kind="ghost" disabled={busy} onClick={undo}>
            {t('memory.undo')}
          </Button>
        </div>
      )}
      {notes.length === 0 ? (
        <EmptyPlaceholder isRow icon={NotebookText} message={emptyText} />
      ) : (
        <ul className={cssClasses.list}>
          {notes.map(note => (
            <NoteItem
              key={note.id}
              note={note}
              task={note.author.by === 'agent' && note.author.taskId !== null ? tasks[note.author.taskId] : undefined}
              busy={busy}
              picking={picking && { isPicked: picking.picked.has(note.id), onPick: isPicked => picking.onPick(note.id, isPicked) }}
              onChange={change => onChange(note.id, change)}
              onDelete={() => onDelete(note)}
            />
          ))}
        </ul>
      )}
    </Group>
  );
}

export namespace NoteSection {
  export interface Props {
    /** Left out where it is the only group: then the page's title is enough. */
    title?: string | undefined;
    description?: string | undefined;
    /** What can be done with several of its notes. */
    actions?: React.ReactNode;
    emptyText: string;
    notes: readonly Note[];
    tasks: Readonly<Record<Id, NoteTask>>;
    busy: boolean;
    /** Set while notes are chosen. */
    picking?: { picked: ReadonlySet<Id>; onPick: (id: Id, isPicked: boolean) => void } | undefined;
    onChange: (id: Id, change: NotesService.Change) => Promise<boolean>;
    onDelete: (note: Note) => void;
    /** Set just after a note of this list was deleted and can be brought back. */
    undo?: (() => void) | undefined;
    /** On the button that brings it back, so that the page can give it the focus. */
    undoRef?: React.Ref<HTMLButtonElement> | undefined;
  }
}
