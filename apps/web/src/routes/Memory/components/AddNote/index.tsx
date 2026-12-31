import type { Id } from '@orc/contracts';
import { Dialog } from 'components/ui/Dialog';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNoteActions } from '../../hooks/useNoteActions';
import { NoteForm } from '../NoteForm';

/** The form for a new note where the page has no room for it. It works also while the list can't be read. */
export function AddNote({ projectId, open, onClose, children }: AddNote.Props) {
  const { t } = useTranslation();
  const { busy, create } = useNoteActions();
  return (
    <Dialog open={open} title={t('memory.add')} onClose={onClose}>
      <NoteForm projectId={projectId} busy={busy} onCreate={create} onSaved={onClose} />
      {children}
    </Dialog>
  );
}

export namespace AddNote {
  export interface Props {
    /** Null: a note for all projects. */
    projectId: Id | null;
    open: boolean;
    onClose: () => void;
    /** Below the form. */
    children?: React.ReactNode;
  }
}
